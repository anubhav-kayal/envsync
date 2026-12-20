import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresDirectory, seedProjects} from '../src/server/directory.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresProjectAccess} from '../src/server/project-access.mjs';
import {postgresProjects} from '../src/server/projects.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let access;
let projects;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const store = postgresStore(db.runtime());
  access = postgresProjectAccess(store);
  projects = postgresProjects(store);
  for (const name of ['owner', 'admin', 'maint', 'ann', 'bob', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());
const sql = (text, args = []) => db.admin.query(text, args);

/** An organization with workspaces "a" and "b" and project "p" in "a". ann is in both workspaces, bob only in "a", maint maintains "a". */
async function company() {
  const id = 'org' + ++n;
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['maint', 'member'], ['ann', 'member'], ['bob', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  for (const name of ['a', 'b']) await sql('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $3)', [name + id, id, name]);
  for (const [space, user, role] of [['a', 'maint', 'maintainer'], ['a', 'ann', 'viewer'], ['a', 'bob', 'viewer'], ['b', 'ann', 'viewer']]) {
    await sql('INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)', [space + id, id, user, role]);
  }
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'P')", ['p' + id, id, 'a' + id]);
  return id;
}
const events = id => sql("SELECT action FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'project.%' ORDER BY id", [id]).then(result => result.rows.map(row => row.action));

test('a restricted project is opened only by those listed, and a maintainer cannot change that', async () => {
  const id = await company();
  const p = 'p' + id;
  assert.deepEqual(await access.setRestricted('maint', p, true), {decision: 'forbid'});
  assert.deepEqual(await access.setRestricted('stranger', p, true), {decision: 'hide'});
  assert.deepEqual(await access.setRestricted('admin', p, true), {decision: 'allow', item: {id: p, restricted: true}});
  assert.deepEqual(await projects.get('ann', p), {decision: 'hide'}, 'nobody is listed yet');
  assert.deepEqual(await access.allow('admin', p, 'ann'), {decision: 'allow'});
  assert.deepEqual(await access.allow('admin', p, 'ann'), {decision: 'allow'}, 'listing twice is harmless');
  assert.equal((await projects.get('ann', p)).item.role, 'viewer');
  assert.deepEqual(await projects.get('bob', p), {decision: 'hide'});
  assert.deepEqual((await access.people('owner', p)).items.map(item => [item.userId, item.role]), [['ann', 'viewer']]);
  assert.deepEqual(await access.disallow('admin', p, 'ann'), {decision: 'allow'});
  assert.deepEqual(await access.disallow('admin', p, 'ann'), {problem: 'target'});
  assert.deepEqual(await projects.get('ann', p), {decision: 'hide'});
  assert.deepEqual(await access.setRestricted('admin', p, false), {decision: 'allow', item: {id: p, restricted: false}});
  assert.equal((await projects.get('ann', p)).item.role, 'viewer');
  assert.deepEqual(await events(id), ['project.access_changed', 'project.person_added', 'project.person_removed', 'project.access_changed']);
});

test('only a member of the project workspace can be listed for it', async () => {
  const id = await company();
  assert.deepEqual(await access.allow('admin', 'p' + id, 'ann'), {decision: 'allow'});
  for (const target of ['owner', 'stranger', 'nobody']) assert.deepEqual(await access.allow('admin', 'p' + id, target), {problem: 'target'}, target);
  assert.deepEqual(await access.allow('maint', 'p' + id, 'bob'), {decision: 'forbid'});
});

test('moving needs an administrator and a workspace of the same organization, and keeps only the listed people who are in the new one', async () => {
  const id = await company();
  const other = await company();
  const p = 'p' + id;
  assert.deepEqual(await access.move('maint', p, 'b' + id), {decision: 'forbid'});
  await access.setRestricted('admin', p, true);
  assert.deepEqual(await access.move('maint', p, 'b' + id), {decision: 'hide'}, 'unlisted, a maintainer cannot even tell it is there');
  for (const user of ['ann', 'bob']) await access.allow('admin', p, user);
  assert.deepEqual(await access.move('admin', p, 'b' + other), {problem: 'target'}, 'another organization');
  assert.deepEqual(await access.move('admin', p, 'a' + id), {problem: 'target'}, 'where it already is');
  assert.deepEqual(await access.move('admin', p, 'nothing'), {problem: 'target'});
  assert.deepEqual(await access.move('admin', p, 'b' + id), {decision: 'allow'});
  assert.equal((await projects.get('admin', p)).item.workspaceId, 'b' + id);
  assert.equal((await projects.get('ann', p)).item.role, 'viewer', 'ann is in both workspaces and stays listed');
  assert.deepEqual(await projects.get('bob', p), {decision: 'hide'}, 'bob is not in the new workspace');
  assert.deepEqual(await projects.get('maint', p), {decision: 'hide'});
  assert.deepEqual((await access.people('admin', p)).items.map(item => item.userId), ['ann']);
  assert.equal((await sql('SELECT restricted FROM envsync_projects WHERE id = $1', [p])).rows[0].restricted, true);
});

test('seeding again never puts a moved project back', async () => {
  const entry = {id: 'moved-' + ++n, organization: 'Moves ' + n, workspace: 'First'};
  assert.deepEqual(await seedProjects(postgresStore(db.runtime()), [entry]), [entry.id]);
  const {rows: [row]} = await sql('SELECT organization_id AS org FROM envsync_projects WHERE id = $1', [entry.id]);
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, 'owner', 'owner')", [row.org]);
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('second-' || $1, $1, 'Second')", [row.org]);
  assert.deepEqual(await access.move('owner', entry.id, 'second-' + row.org), {decision: 'allow'});
  assert.deepEqual(await seedProjects(postgresStore(db.runtime()), [entry]), []);
  assert.equal((await sql('SELECT workspace_id AS w FROM envsync_projects WHERE id = $1', [entry.id])).rows[0].w, 'second-' + row.org);
});

test('a change to a project shows in that project\'s own ledger, which another project cannot read', async () => {
  const id = await company();
  const p = 'p' + id;
  await access.setRestricted('admin', p, true);
  const store = postgresStore(db.runtime());
  const {items} = await store.activity(p, {limit: 50, before: null, action: null, actorKind: null, since: null, until: null});
  assert.deepEqual(items.map(row => row.action), ['project.access_changed']);
  const other = await store.activity('p' + (id === 'org1' ? 'org2' : 'org1'), {limit: 50, before: null, action: null, actorKind: null, since: null, until: null});
  assert.equal(other.items.some(row => row.subjectId === p), false);
});

test('turning off file credentials affects that project only, is for administrators, and is recorded', async () => {
  const id = await company();
  const other = 'q' + id;
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'Q')", [other, id, 'a' + id]);
  const directory = postgresDirectory(postgresStore(db.runtime()));
  const p = 'p' + id;
  assert.equal((await projects.get('admin', p)).item.fileCredentials, true);
  assert.deepEqual(await access.setFileCredentials('maint', p, false), {decision: 'forbid'});
  assert.deepEqual(await access.setFileCredentials('stranger', p, false), {decision: 'hide'});
  assert.equal(await directory.acceptsFileCredentials(p), true, 'a refused change changes nothing');
  assert.deepEqual(await access.setFileCredentials('admin', p, false), {decision: 'allow', item: {id: p, fileCredentials: false}});
  assert.equal(await directory.acceptsFileCredentials(p), false);
  assert.equal(await directory.acceptsFileCredentials(other), true, 'the other project keeps its credentials');
  assert.equal((await projects.get('admin', p)).item.fileCredentials, false);
  assert.deepEqual(await access.setFileCredentials('admin', p, false), {decision: 'allow', item: {id: p, fileCredentials: false}}, 'again changes nothing');
  assert.deepEqual(await access.setFileCredentials('owner', p, true), {decision: 'allow', item: {id: p, fileCredentials: true}});
  assert.equal(await directory.acceptsFileCredentials(p), true);
  const noted = await sql("SELECT detail FROM envsync_activity WHERE organization_id = $1 AND action = 'project.file_credentials_changed' ORDER BY id", [id]);
  assert.deepEqual(noted.rows.map(row => row.detail), [{accept: false}, {accept: true}]);
});
