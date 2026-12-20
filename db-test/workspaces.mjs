import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {NameInUse, postgresWorkspaces} from '../src/server/workspaces.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let spaces;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  spaces = postgresWorkspaces(postgresStore(db.runtime()));
  for (const name of ['owner', 'admin', 'ann', 'bob', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());

/** A fresh organization: an owner, an administrator, and two ordinary members; ann is in workspace "a", bob in none. */
async function company() {
  const id = 'org' + ++n;
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['ann', 'member'], ['bob', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  for (const name of ['a', 'b']) await sql('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $3)', [name + id, id, name]);
  await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, 'ann', 'viewer')", ['a' + id, id]);
  return id;
}
const events = id => db.admin.query("SELECT action, detail FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'workspace.%' ORDER BY id", [id]).then(result => result.rows);

test('administrators see every workspace, a member only the ones they are in, a stranger nothing', async () => {
  const id = await company();
  assert.deepEqual((await spaces.list('admin', id)).items.map(item => [item.name, item.role]), [['a', 'administrator'], ['b', 'administrator']]);
  assert.deepEqual((await spaces.list('ann', id)).items.map(item => [item.name, item.role]), [['a', 'viewer']]);
  assert.deepEqual((await spaces.list('bob', id)).items, []);
  assert.deepEqual(await spaces.list('stranger', id), {decision: 'hide'});
});

test('one workspace is found by its id alone, and is the same 404 for a missing one, a stranger and a member not in it', async () => {
  const id = await company();
  assert.equal((await spaces.get('owner', 'b' + id)).item.organizationId, id);
  assert.equal((await spaces.get('ann', 'a' + id)).item.role, 'viewer');
  for (const [user, workspace] of [['ann', 'b' + id], ['stranger', 'a' + id], ['owner', 'nothing']]) assert.deepEqual(await spaces.get(user, workspace), {decision: 'hide'});
});

test('administrators make and change workspaces, others are refused, and each change is recorded', async () => {
  const id = await company();
  assert.deepEqual(await spaces.create('ann', id, {name: 'new', description: ''}), {decision: 'forbid'});
  assert.deepEqual(await spaces.create('stranger', id, {name: 'new', description: ''}), {decision: 'hide'});
  const made = await spaces.create('admin', id, {name: 'new', description: 'Payments'});
  assert.equal(made.item.description, 'Payments');
  await assert.rejects(spaces.create('owner', id, {name: 'new', description: ''}), NameInUse);
  assert.deepEqual(await spaces.update('ann', 'a' + id, {name: 'x'}), {decision: 'forbid'}, 'a member of it cannot rename it');
  assert.deepEqual(await spaces.update('bob', 'a' + id, {name: 'x'}), {decision: 'hide'});
  await assert.rejects(spaces.update('owner', 'a' + id, {name: 'b'}), NameInUse);
  assert.equal((await spaces.update('owner', 'a' + id, {description: 'Billing'})).item.description, 'Billing');
  assert.deepEqual((await events(id)).map(row => row.action), ['workspace.created', 'workspace.updated']);
});

test('ordinary members are put in a workspace and taken out again, and administrators cannot be listed in one', async () => {
  const id = await company();
  assert.deepEqual(await spaces.setMember('admin', 'b' + id, 'bob', 'maintainer'), {decision: 'allow'});
  assert.deepEqual(await spaces.setMember('admin', 'b' + id, 'bob', 'consumer'), {decision: 'allow'}, 'again changes the role');
  assert.deepEqual(await spaces.setMember('admin', 'b' + id, 'owner', 'viewer'), {problem: 'target'});
  assert.deepEqual(await spaces.setMember('admin', 'b' + id, 'stranger', 'viewer'), {problem: 'target'});
  assert.deepEqual(await spaces.setMember('ann', 'a' + id, 'bob', 'viewer'), {decision: 'forbid'});
  assert.deepEqual((await spaces.members('owner', 'b' + id)).items.map(item => [item.userId, item.role, item.email]), [['bob', 'consumer', 'bob@example.test']]);
  assert.deepEqual(await spaces.members('ann', 'a' + id), {decision: 'forbid'});
  assert.deepEqual(await spaces.removeMember('admin', 'b' + id, 'bob'), {decision: 'allow'});
  assert.deepEqual(await spaces.removeMember('admin', 'b' + id, 'bob'), {problem: 'target'});
  assert.deepEqual((await events(id)).map(row => row.action), ['workspace.member_set', 'workspace.member_set', 'workspace.member_removed']);
});

test('removing someone from a workspace also removes their place on its restricted projects', async () => {
  const id = await company();
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name, restricted) VALUES ($1, $2, $3, 'p', true)", ['p' + id, id, 'a' + id]);
  await db.admin.query("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ($1, $2, $3, 'ann')", ['p' + id, 'a' + id, id]);
  await spaces.removeMember('admin', 'a' + id, 'ann');
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_project_people WHERE project_id = $1', ['p' + id])).rowCount, 0);
});
