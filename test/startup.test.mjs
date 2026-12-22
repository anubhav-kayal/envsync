import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';
import {ConfigError, grantStatements, migrate, migrations, quoteRole, runtimeGrants} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';

function fakePool({missing = [], absent = [], done = migrations.map(step => step.version), usage = true} = {}) {
  return {
    async query(sql, args) {
      if (sql.includes('current_user AS role')) return {rows: [{role: 'envsync_runtime'}]};
      if (sql.includes('to_regclass')) return {rows: [{exists: !absent.includes(args[0])}]};
      if (sql.includes('has_table_privilege')) return {rows: [{allowed: !missing.includes(args.join(' '))}]};
      if (sql.includes('has_schema_privilege')) return {rows: [{usage}]};
      if (sql.includes('FROM envsync_migrations')) return {rows: done.map(version => ({version}))};
      throw new Error('unexpected ' + sql);
    },
  };
}

test('startup names a missing grant', async () => {
  const problems = await startupProblems(fakePool({missing: ['envsync_policies UPDATE', 'envsync_audit_events INSERT']}));
  const text = problems.join('\n');
  assert.match(text, /GRANT INSERT ON envsync_audit_events TO "envsync_runtime";/);
  assert.match(text, /GRANT UPDATE ON envsync_policies TO "envsync_runtime";/);
  assert.match(text, /ENVSYNC_RUNTIME_ROLE=envsync_runtime/);
  assert.equal(text.includes('envsync_scans'), false);
});

test('startup asks for schema usage, missing tables, and pending migrations', async () => {
  assert.match((await startupProblems(fakePool({absent: ['envsync_migrations']}))).join('\n'), /envsync_migrations does not exist\. Run "migrate".*ENVSYNC_RUNTIME_ROLE=envsync_runtime/);
  assert.match((await startupProblems(fakePool({done: []}))).join('\n'), /migrations 1, 2, 3, 4, 5 have not been applied.*ENVSYNC_RUNTIME_ROLE=envsync_runtime/);
  assert.deepEqual(await startupProblems(fakePool()), []);
});

test('a missing schema usage grant is reported once, as the cause, with every grant', async () => {
  // PostgreSQL hides tables from a role without USAGE, so no table problem may be reported.
  const problems = await startupProblems(fakePool({absent: ['envsync_scans'], usage: false}));
  const text = problems.join('\n');
  assert.match(text, /cannot use schema public/);
  assert.match(text, /GRANT USAGE ON SCHEMA public TO "envsync_runtime";/);
  assert.match(text, /GRANT SELECT ON envsync_migrations TO "envsync_runtime";/);
  assert.equal(text.includes('does not exist'), false);
});

test('runtime role names are quoted, not rejected', () => {
  assert.equal(quoteRole('envsync_runtime'), '"envsync_runtime"');
  assert.equal(quoteRole('envsync-app'), '"envsync-app"');
  assert.equal(quoteRole('a"b; DROP'), '"a""b; DROP"');
  for (const bad of ['', 'a\0b', 'x'.repeat(64), undefined]) assert.throws(() => quoteRole(/** @type {any} */ (bad)));
  const text = grantStatements('r1').join('\n');
  for (const [table] of runtimeGrants()) assert.match(text, new RegExp('ON ' + table + ' TO "r1";'));
});

test('migrate grants the runtime role after the steps, even when nothing is pending', async () => {
  const calls = [];
  const pool = /** @type {any} */ ({async connect() {
    return {
      async query(/** @type {string} */ sql) {
        calls.push(sql.trim().split('\n')[0]);
        return {rows: sql.startsWith('SELECT version') ? migrations.map(step => ({version: step.version})) : [], rowCount: sql.includes('pg_roles') ? 1 : 0};
      },
      release() {},
    };
  }});
  assert.deepEqual(await migrate(pool, migrations, {runtimeRole: 'envsync_runtime'}), []);
  assert.ok(calls.some(call => call.startsWith('GRANT USAGE ON SCHEMA public TO "envsync_runtime"')));
  await assert.rejects(migrate(pool, migrations, {runtimeRole: 'a\0b'}), /1 to 63 bytes/);
});

test('migrate names a runtime role that does not exist', async () => {
  const pool = /** @type {any} */ ({async connect() {
    return {async query() { return {rows: [], rowCount: 0}; }, release() {}};
  }});
  await assert.rejects(migrate(pool, [], {runtimeRole: 'nobody_here'}), error =>
    error instanceof ConfigError && /Role nobody_here does not exist/.test(error.message));
});

test('migrate keeps the original error when rollback and unlock also fail', async () => {
  let released = false;
  const pool = /** @type {any} */ ({async connect() {
    return {
      async query(/** @type {string} */ sql) {
        if (sql.includes('ROLLBACK') || sql.includes('pg_advisory_unlock')) throw new Error('connection lost');
        if (sql.includes('SELECT 1 FROM broken')) throw new Error('step failed');
        return {rows: [], rowCount: 0};
      },
      release(/** @type {any} */ error) { released = Boolean(error); },
    };
  }});
  await assert.rejects(migrate(pool, [{version: 1, name: 'x', sql: 'SELECT 1 FROM broken'}]), /step failed/);
  assert.equal(released, true, 'the connection is discarded');
});

test('the shipped Kubernetes job grants the runtime role', () => {
  const job = parse(readFileSync(new URL('../deploy/kubernetes/migrate.yaml', import.meta.url), 'utf8'));
  const env = job.spec.template.spec.containers[0].env;
  assert.equal(env.find(/** @type {any} */ entry => entry.name === 'ENVSYNC_RUNTIME_ROLE')?.value, 'envsync_runtime');
  const app = parse(readFileSync(new URL('../deploy/kubernetes/deployment.yaml', import.meta.url), 'utf8'));
  assert.equal(app.spec.template.spec.containers[0].env.some(/** @type {any} */ entry => entry.name === 'ADMIN_DATABASE_URL'), false);
  assert.match(readFileSync(new URL('../deploy/compose.yaml', import.meta.url), 'utf8'), /ENVSYNC_RUNTIME_ROLE: \$\{ENVSYNC_RUNTIME_ROLE:-\}/);
});

test('accounts mode needs the people and session tables and migration, today\'s mode does not', async () => {
  const withoutAccounts = migrations.filter(step => !step.accounts).map(step => step.version);
  assert.ok(migrations.some(step => step.accounts), 'migration 6 is marked as needed only by accounts mode');
  assert.deepEqual(await startupProblems(fakePool({done: withoutAccounts})), []);
  const pending = await startupProblems(fakePool({done: withoutAccounts}), undefined, {accounts: true});
  assert.match(pending.join('\n'), /migrations 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23 have not been applied.*ENVSYNC_ACCOUNTS=true/);
  const missing = await startupProblems(fakePool({missing: ['envsync_sessions DELETE']}), undefined, {accounts: true});
  assert.match(missing.join('\n'), /GRANT DELETE ON envsync_sessions TO "envsync_runtime";/);
  assert.deepEqual(await startupProblems(fakePool({missing: ['envsync_sessions DELETE']})), [], 'ignored without accounts');
  const names = runtimeGrants({accounts: true}).map(([table]) => table);
  assert.ok(names.includes('envsync_users') && !runtimeGrants().some(([table]) => table === 'envsync_users'));
  assert.ok(grantStatements('r1', {accounts: true}).join('\n').includes('ON envsync_challenges TO "r1"'));
  assert.equal(grantStatements('r1').join('\n').includes('envsync_challenges'), false);
});
