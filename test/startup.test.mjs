import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';
import {grantStatements, migrate, migrations, quoteRole, runtimeGrants} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';

function fakePool({missing = [], absent = [], done = [1], usage = true} = {}) {
  return {
    async query(sql, args) {
      if (sql.includes('current_user AS role')) return {rows: [{role: 'envsync_runtime'}]};
      if (sql.includes('to_regclass')) return {rows: [{exists: !absent.includes(args[0])}]};
      if (sql.includes('has_table_privilege')) return {rows: [{allowed: !missing.includes(args.join(' '))}]};
      if (sql.includes('has_schema_privilege')) return {rows: [{allowed: usage}]};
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
  assert.match((await startupProblems(fakePool({missing: ['envsync_scans SELECT'], usage: false}))).join('\n'), /GRANT USAGE ON SCHEMA public/);
  assert.match((await startupProblems(fakePool({absent: ['envsync_migrations']}))).join('\n'), /envsync_migrations does not exist\. Run "migrate"/);
  assert.match((await startupProblems(fakePool({done: []}))).join('\n'), /migrations 1 have not been applied/);
  assert.deepEqual(await startupProblems(fakePool()), []);
});

test('runtime role names are validated and quoted', () => {
  assert.equal(quoteRole('envsync_runtime'), '"envsync_runtime"');
  for (const bad of ['', 'a"b', 'a b', '1a', 'x;DROP', undefined]) assert.throws(() => quoteRole(/** @type {any} */ (bad)));
  const text = grantStatements('r1').join('\n');
  for (const [table] of runtimeGrants()) assert.match(text, new RegExp('ON ' + table + ' TO "r1";'));
});

test('migrate grants the runtime role after the steps, even when nothing is pending', async () => {
  const calls = [];
  const pool = /** @type {any} */ ({async connect() {
    return {
      async query(/** @type {string} */ sql) {
        calls.push(sql.trim().split('\n')[0]);
        return {rows: sql.startsWith('SELECT version') ? [{version: 1}] : []};
      },
      release() {},
    };
  }});
  assert.deepEqual(await migrate(pool, migrations, {runtimeRole: 'envsync_runtime'}), []);
  assert.ok(calls.some(call => call.startsWith('GRANT USAGE ON SCHEMA public TO "envsync_runtime"')));
  await assert.rejects(migrate(pool, migrations, {runtimeRole: 'bad role'}), /simple role name/);
});

test('the shipped Kubernetes job grants the runtime role', () => {
  const job = parse(readFileSync(new URL('../deploy/kubernetes/migrate.yaml', import.meta.url), 'utf8'));
  const env = job.spec.template.spec.containers[0].env;
  assert.equal(env.find(/** @type {any} */ entry => entry.name === 'ENVSYNC_RUNTIME_ROLE')?.value, 'envsync_runtime');
  const app = parse(readFileSync(new URL('../deploy/kubernetes/deployment.yaml', import.meta.url), 'utf8'));
  assert.equal(app.spec.template.spec.containers[0].env.some(/** @type {any} */ entry => entry.name === 'ADMIN_DATABASE_URL'), false);
  assert.match(readFileSync(new URL('../deploy/compose.yaml', import.meta.url), 'utf8'), /ENVSYNC_RUNTIME_ROLE: \$\{ENVSYNC_RUNTIME_ROLE:-\}/);
});
