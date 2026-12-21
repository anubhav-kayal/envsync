import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {eraseProject} from '../src/server/erase.mjs';
import {prepareKeys} from '../src/server/key-checks.mjs';
import {ConfigError, migrate} from '../src/server/migrations.mjs';
import {requireIsolation, startupProblems} from '../src/server/startup.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {vaultTables} from '../src/server/vault-schema.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true});
  runtime = db.runtime();
  store = postgresStore(runtime);
  await db.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('o-a', 'o-a', 'A')");
  await db.admin.query("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w-a', 'o-a', 'W')");
  for (const project of ['p-a', 'p-b']) {
    await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, 'o-a', 'w-a', $1)", [project]);
    await db.admin.query("INSERT INTO envsync_environments(id, project, slug, name, position) VALUES ('e-' || $1, $1, 'production', 'Production', 0)", [project]);
    await db.admin.query("INSERT INTO envsync_environment_targets(project, target, environment_id) VALUES ($1, 'web/production', 'e-' || $1)", [project]);
    await db.admin.query("INSERT INTO envsync_values(environment_id, project, key, position, key_id, sealed, size) VALUES ('e-' || $1, $1, 'DATABASE_URL', 0, 'k1', 'v1.k1.x.y', 30)", [project]);
  }
});
after(() => db.drop());

const as = (settings, sql, args = []) => store.within(settings, client => client.query(sql, args));

test('the restricted role passes the vault checks, and one missing the vault grants is named at startup', async () => {
  await requireIsolation(runtime, {accounts: true, vault: true});
  assert.deepEqual(await startupProblems(runtime, undefined, {accounts: true, vault: true}), []);
  const plain = await freshDatabase({role: true});
  try {
    await migrate(plain.admin, undefined, {runtimeRole: plain.roleName, accounts: true});
    assert.deepEqual(await startupProblems(plain.runtime(), undefined, {accounts: true}), [], 'without the vault nothing more is needed');
    const text = (await startupProblems(plain.runtime(), undefined, {accounts: true, vault: true})).join('\n');
    assert.match(text, /GRANT SELECT, INSERT, UPDATE, DELETE ON envsync_values TO/);
    assert.match(text, /ENVSYNC_VAULT=true/);
  } finally {
    await plain.drop();
  }
});

test('the vault refuses a role that bypasses isolation', async () => {
  await assert.rejects(requireIsolation(db.admin, {accounts: true, vault: true}), error => error instanceof ConfigError && /bypass row-level security/.test(error.message));
});

test('a project scope opens that project\'s environments, targets and values and no other, and no scope opens nothing', async () => {
  for (const {table} of vaultTables) assert.equal((await as({}, `SELECT 1 FROM ${table}`)).rowCount, 0, table + ' without a scope');
  for (const {table} of vaultTables) {
    const rows = (await as({'envsync.project': 'p-a'}, `SELECT project FROM ${table}`)).rows;
    assert.deepEqual(rows, [{project: 'p-a'}], table);
  }
  await assert.rejects(as({'envsync.project': 'p-a'}, "INSERT INTO envsync_values(environment_id, project, key, position, key_id, sealed, size) VALUES ('e-p-b', 'p-b', 'X', 1, 'k1', 's', 1)"), {code: '42501'});
  await assert.rejects(as({'envsync.project': 'p-a'}, "INSERT INTO envsync_environments(id, project, slug, name, position) VALUES ('e-x', 'p-b', 'x', 'X', 1)"), {code: '42501'});
  assert.equal((await as({'envsync.project': 'p-a'}, "UPDATE envsync_values SET key_id = 'k2' WHERE project = 'p-b'")).rowCount, 0);
  assert.equal((await as({'envsync.project': 'p-a'}, "DELETE FROM envsync_environments WHERE project = 'p-b'")).rowCount, 0);
  assert.equal((await as({'envsync.organization': 'o-a'}, 'SELECT 1 FROM envsync_values')).rowCount, 0, 'an organization scope opens no values');
});

test('the startup scope shows that a value exists, and nothing about environments', async () => {
  assert.equal((await as({'envsync.startup': 'on'}, 'SELECT 1 FROM envsync_values')).rowCount, 2);
  assert.equal((await as({'envsync.startup': 'on'}, 'SELECT 1 FROM envsync_environments')).rowCount, 0);
});

test('a name outside the allowed shape, an unknown environment and a repeated slug are refused', async () => {
  const project = {'envsync.project': 'p-a'};
  await assert.rejects(as(project, "INSERT INTO envsync_values(environment_id, project, key, position, key_id, sealed, size) VALUES ('e-p-a', 'p-a', '1BAD', 1, 'k1', 's', 1)"), {code: '23514'});
  await assert.rejects(as(project, "INSERT INTO envsync_values(environment_id, project, key, position, key_id, sealed, size) VALUES ('nope', 'p-a', 'X', 1, 'k1', 's', 1)"), {code: '23503'});
  await assert.rejects(as(project, "INSERT INTO envsync_environments(id, project, slug, name, position) VALUES ('e-y', 'p-a', 'production', 'Again', 1)"), {code: '23505'});
  await assert.rejects(as(project, "INSERT INTO envsync_environments(id, project, slug, name, position) VALUES ('e-z', 'p-a', 'Bad Slug', 'Z', 1)"), {code: '23514'});
});

test('deleting a project takes its environments, targets and values with it', async () => {
  await store.within({'envsync.organization': 'o-a'}, client => eraseProject(client, 'p-b'));
  for (const {table} of vaultTables) assert.equal((await db.admin.query(`SELECT 1 FROM ${table} WHERE project = 'p-b' OR ${table === 'envsync_environments' ? 'id' : 'environment_id'} = 'e-p-b'`)).rowCount, 0, table);
  assert.equal((await db.admin.query("SELECT 1 FROM envsync_values WHERE project = 'p-a'")).rowCount, 1);
});

test('stored values mean the key file is needed, however the vault switch is set', async () => {
  await assert.rejects(prepareKeys(store, {path: ''}), /holds sealed secrets/);
});
