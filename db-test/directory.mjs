import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {directoryTables} from '../src/server/directory-schema.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  runtime = db.runtime();
  store = postgresStore(runtime);
  // Two organizations with a person each, set up as the owner role would after a seed.
  for (const user of ['u-ann', 'u-bob']) await db.admin.query('INSERT INTO envsync_users(id) VALUES ($1)', [user]);
  for (const [org, user, workspace] of [['o-a', 'u-ann', 'w-a'], ['o-b', 'u-bob', 'w-b']]) {
    await db.admin.query('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [org]);
    await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'owner')", [org, user]);
    await db.admin.query('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $1)', [workspace, org]);
    await db.admin.query("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, 'maintainer')", [workspace, org, user]);
    await db.admin.query('INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, $1)', ['p-' + org, org, workspace]);
  }
});
after(() => db.drop());

const as = (settings, sql, args = []) => store.within(settings, client => client.query(sql, args));

test('the restricted role passes the checks with the directory tables, which today\'s mode does not need', async () => {
  await verifyRestrictedRole(runtime, {accounts: true});
  assert.deepEqual(await startupProblems(runtime, undefined, {accounts: true}), []);
  assert.ok(directoryTables.length >= 7);
});

test('an organization scope opens that organization and nothing else, and no scope opens nothing', async () => {
  for (const {table} of directoryTables) {
    assert.equal((await runtime.query(`SELECT 1 FROM ${table}`)).rowCount, 0, table + ' without a scope');
  }
  const seen = await as({'envsync.organization': 'o-a'}, 'SELECT id FROM envsync_projects');
  assert.deepEqual(seen.rows, [{id: 'p-o-a'}]);
  assert.deepEqual((await as({'envsync.organization': 'o-a'}, 'SELECT id FROM envsync_workspaces')).rows, [{id: 'w-a'}]);
  await assert.rejects(as({'envsync.organization': 'o-a'},
    "INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w-x', 'o-b', 'x')"), {code: '42501'});
  const moved = await as({'envsync.organization': 'o-a'}, "UPDATE envsync_projects SET name = 'x' WHERE id = 'p-o-b'");
  assert.equal(moved.rowCount, 0);
});

test('a person sees the organizations they belong to, and one project is opened by its own scope', async () => {
  const mine = await as({'envsync.user': 'u-ann'}, 'SELECT id FROM envsync_organizations');
  assert.deepEqual(mine.rows, [{id: 'o-a'}]);
  assert.deepEqual((await as({'envsync.user': 'u-ann'}, 'SELECT organization_id FROM envsync_members')).rows, [{organization_id: 'o-a'}]);
  const one = await as({'envsync.project': 'p-o-b'}, 'SELECT id FROM envsync_projects');
  assert.deepEqual(one.rows, [{id: 'p-o-b'}]);
  await assert.rejects(as({'envsync.user': 'u-ann'}, "INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('o-b', 'u-ann', 'member')"), {code: '42501'});
});

test('the seed scope can add the directory but never change or delete it', async () => {
  await as({'envsync.seed': 'on'}, "INSERT INTO envsync_organizations(id, address, name) VALUES ('o-s', 'seeded', 'Seeded')");
  const deleted = await as({'envsync.seed': 'on'}, "DELETE FROM envsync_organizations WHERE id = 'o-s'");
  assert.equal(deleted.rowCount, 0);
  const renamed = await as({'envsync.seed': 'on'}, "UPDATE envsync_organizations SET name = 'x' WHERE id = 'o-s'");
  assert.equal(renamed.rowCount, 0);
  assert.equal((await as({}, 'SELECT 1 FROM envsync_organizations')).rowCount, 0);
});

test('an organization never has two owners, even when claims race', async () => {
  await db.admin.query("INSERT INTO envsync_users(id) VALUES ('u-c1'), ('u-c2'), ('u-c3')");
  await db.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('o-c', 'claim', 'Claim')");
  const claims = ['u-c1', 'u-c2', 'u-c3'].map(user => as({'envsync.organization': 'o-c'},
    "INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('o-c', $1, 'owner')", [user]).then(() => 1, error => {
    assert.equal(error.code, '23505');
    return 0;
  }));
  assert.equal((await Promise.all(claims)).reduce((a, b) => a + b, 0), 1);
});

test('removing a member removes their workspace places and restricted-project access', async () => {
  await db.admin.query("INSERT INTO envsync_users(id) VALUES ('u-dee')");
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('o-a', 'u-dee', 'member')");
  await db.admin.query("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('w-a', 'o-a', 'u-dee', 'viewer')");
  await db.admin.query("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ('p-o-a', 'w-a', 'o-a', 'u-dee')");
  await as({'envsync.organization': 'o-a'}, "DELETE FROM envsync_members WHERE user_id = 'u-dee'");
  for (const table of ['envsync_workspace_members', 'envsync_project_people']) {
    assert.equal((await db.admin.query(`SELECT 1 FROM ${table} WHERE user_id = 'u-dee'`)).rowCount, 0, table);
  }
});
