import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresProjectPeople} from '../src/server/project-people.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let people;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  people = postgresProjectPeople(store);
  for (const name of ['owner', 'admin', 'maint', 'viewer', 'outside', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
  const sql = (text, args = []) => db.admin.query(text, args);
  for (const org of ['one', 'two']) {
    await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [org]);
    await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, 'w')", ['w' + org, org]);
    await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'Open')", ['open-' + org, org, 'w' + org]);
    await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name, restricted) VALUES ($1, $2, $3, 'Closed', true)", ['closed-' + org, org, 'w' + org]);
  }
  for (const [org, user, role] of [['one', 'owner', 'owner'], ['one', 'admin', 'administrator'], ['one', 'maint', 'member'], ['one', 'viewer', 'member'], ['one', 'outside', 'member'], ['two', 'maint', 'owner']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [org, user, role]);
  }
  for (const user of ['maint', 'viewer']) {
    await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('wone', 'one', $1, 'viewer')", [user]);
  }
  await sql("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ('closed-one', 'wone', 'one', 'viewer')");
});
after(() => db.drop());

const read = async user => Object.fromEntries((await people.forPerson(user)).items.map(item => [item.project, item.names]));

test('each person sees the people of the projects they can open, by the rule for opening one', async () => {
  // Owner and administrator reach every project; a workspace member reaches an open one, a restricted one only when listed.
  const all = {'closed-one': ['ADMIN', 'OWNER', 'VIEWER'], 'open-one': ['ADMIN', 'MAINT', 'OWNER', 'VIEWER']};
  assert.deepEqual(await read('owner'), all);
  assert.deepEqual(await read('admin'), all);
  assert.deepEqual(await read('viewer'), all);
  assert.deepEqual(await read('maint'), {'open-one': ['ADMIN', 'MAINT', 'OWNER', 'VIEWER'], 'closed-two': ['MAINT'], 'open-two': ['MAINT']});
});

test('nobody from another organization is shown, and a person who can open nothing gets nothing', async () => {
  const seen = await people.forPerson('maint');
  const names = project => seen.items.find(item => item.project === project).names;
  assert.ok(!names('open-two').includes('OWNER'), 'a person of organization one is not shown on a project of organization two');
  assert.deepEqual(names('closed-two'), ['MAINT']);
  assert.deepEqual((await people.forPerson('outside')).items, []);
  assert.deepEqual((await people.forPerson('stranger')).items, []);
  assert.deepEqual((await people.forPerson('nobody-at-all')).items, []);
});

test('the count is everyone, and the names are capped', async () => {
  const entry = (await people.forPerson('owner')).items.find(item => item.project === 'open-one');
  assert.equal(entry.count, 4);
  assert.equal(entry.names.length, 4);
});

test('past the cap the count is still everyone and only 20 names come back, in order', async () => {
  const sql = (text, args = []) => db.admin.query(text, args);
  for (let n = 0; n < 25; n += 1) {
    const id = 'extra' + String(n).padStart(2, '0');
    await sql('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [id, 'Extra ' + String(n).padStart(2, '0'), id + '@example.test']);
    await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('one', $1, 'member')", [id]);
    await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('wone', 'one', $1, 'viewer')", [id]);
  }
  const entry = (await people.forPerson('owner')).items.find(item => item.project === 'open-one');
  assert.equal(entry.count, 29);
  assert.equal(entry.names.length, 20);
  assert.deepEqual(entry.names.slice(0, 3), ['ADMIN', 'Extra 00', 'Extra 01']);
});

test('more than 200 projects are cut at 200 and say so', async () => {
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) SELECT 'bulk' || n, 'one', 'wone', 'Bulk ' || lpad(n::text, 3, '0') FROM generate_series(1, 210) n");
  const seen = await people.forPerson('owner');
  assert.equal(seen.items.length, 200);
  assert.equal(seen.truncated, true);
});
