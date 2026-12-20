import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresProjects} from '../src/server/projects.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let projects;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  projects = postgresProjects(postgresStore(db.runtime()));
  for (const name of ['owner', 'admin', 'maint', 'viewer', 'outside', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());

/** A fresh organization with workspace "w", a public project "open" and a restricted one "closed" that only "viewer" is listed for. */
async function company() {
  const id = 'org' + ++n;
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['maint', 'member'], ['viewer', 'member'], ['outside', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, 'w')", ['w' + id, id]);
  for (const [user, role] of [['maint', 'maintainer'], ['viewer', 'viewer']]) {
    await sql('INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)', ['w' + id, id, user, role]);
  }
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'Open')", ['open' + id, id, 'w' + id]);
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name, restricted) VALUES ($1, $2, $3, 'Closed', true)", ['closed' + id, id, 'w' + id]);
  await sql("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ($1, $2, $3, 'viewer')", ['closed' + id, 'w' + id, id]);
  return id;
}
const events = id => db.admin.query("SELECT action, subject_id FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'project.%' ORDER BY id", [id]).then(result => result.rows);

test('maintainers, administrators and the owner make projects; viewers and strangers cannot', async () => {
  const id = await company();
  const made = await projects.create('maint', 'w' + id, {name: 'Billing API', description: 'Money'});
  assert.match(made.item.id, /^billing-api-[0-9a-f]{6}$/);
  assert.deepEqual([made.item.role, made.item.restricted, made.item.workspaceId], ['maintainer', false, 'w' + id]);
  assert.equal((await projects.create('admin', 'w' + id, {name: 'B', description: ''})).item.role, 'administrator');
  assert.deepEqual(await projects.create('viewer', 'w' + id, {name: 'C', description: ''}), {decision: 'forbid'});
  assert.deepEqual(await projects.create('outside', 'w' + id, {name: 'C', description: ''}), {decision: 'hide'});
  assert.deepEqual(await projects.create('stranger', 'w' + id, {name: 'C', description: ''}), {decision: 'hide'});
  assert.deepEqual((await events(id)).map(row => row.action), ['project.created', 'project.created']);
});

test('a new project never takes the id of a project that exists or that the projects file seeded, even a deleted one', async () => {
  const id = await company();
  await db.admin.query("INSERT INTO envsync_seeded_projects(file_project_id, deleted_at) VALUES ('gone-id', now())");
  const wanted = ['gone-id', 'open' + id, 'fresh-id'];
  const picky = postgresProjects(postgresStore(db.runtime()), () => /** @type {string} */ (wanted.shift()));
  assert.equal((await picky.create('admin', 'w' + id, {name: 'Any', description: ''})).item.id, 'fresh-id');
  assert.deepEqual(wanted, [], 'the seeded id and the existing id were both passed over');
});

test('a project is read by its id alone, and a restricted one only by those listed for it', async () => {
  const id = await company();
  assert.equal((await projects.get('maint', 'open' + id)).item.role, 'maintainer');
  assert.equal((await projects.get('admin', 'closed' + id)).item.restricted, true);
  assert.equal((await projects.get('viewer', 'closed' + id)).item.role, 'viewer');
  for (const [user, project] of [['maint', 'closed' + id], ['outside', 'open' + id], ['stranger', 'open' + id], ['owner', 'none']]) assert.deepEqual(await projects.get(user, project), {decision: 'hide'});
});

test('listing shows a member only the projects they can open', async () => {
  const id = await company();
  const names = user => projects.list(user, 'w' + id).then(result => result.items?.map(item => item.name) ?? result);
  assert.deepEqual(await names('admin'), ['Closed', 'Open']);
  assert.deepEqual(await names('viewer'), ['Closed', 'Open']);
  assert.deepEqual(await names('maint'), ['Open']);
  assert.deepEqual(await names('outside'), {decision: 'hide'});
});

test('editing needs a maintainer or above, and the same project answers 404 to those who may not see it', async () => {
  const id = await company();
  assert.equal((await projects.update('maint', 'open' + id, {name: 'Renamed'})).item.name, 'Renamed');
  assert.equal((await projects.update('admin', 'open' + id, {description: 'Docs'})).item.name, 'Renamed');
  assert.deepEqual(await projects.update('viewer', 'closed' + id, {name: 'X'}), {decision: 'forbid'});
  assert.deepEqual(await projects.update('maint', 'closed' + id, {name: 'X'}), {decision: 'hide'});
  assert.deepEqual(await projects.update('outside', 'open' + id, {name: 'X'}), {decision: 'hide'});
  assert.deepEqual((await events(id)).map(row => row.action), ['project.updated', 'project.updated']);
});
