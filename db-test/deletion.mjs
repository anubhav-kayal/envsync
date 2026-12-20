import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresDirectory, seedProjects} from '../src/server/directory.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresOrganizations} from '../src/server/organizations.mjs';
import {postgresProjects} from '../src/server/projects.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {postgresWorkspaces} from '../src/server/workspaces.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  for (const name of ['owner', 'admin', 'maint', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());
const sql = (text, args = []) => db.admin.query(text, args);
const count = (table, column, value) => sql(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [value]).then(result => result.rows[0].n);

/** A fresh organization with two workspaces, each holding a project that has a scan, a policy and an audit event. */
async function company() {
  const id = 'org' + ++n;
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['maint', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  for (const name of ['a', 'b']) {
    await sql('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $3)', [name + id, id, name]);
    await sql('INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, $4)', ['p' + name + id, id, name + id, name]);
    const scan = randomUUID();
    await sql("INSERT INTO envsync_scans(project, id, payload) VALUES ($1, $2, '{}')", ['p' + name + id, scan]);
    await sql("INSERT INTO envsync_audit_events(project, scan_id, action) VALUES ($1, $2, 'scan.published')", ['p' + name + id, scan]);
    await sql("INSERT INTO envsync_policies(project, version, policy) VALUES ($1, 1, '{}')", ['p' + name + id]);
  }
  await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, 'maint', 'maintainer')", ['a' + id, id]);
  return id;
}
const kept = project => Promise.all(['envsync_scans', 'envsync_audit_events', 'envsync_policies', 'envsync_projects'].map(table => count(table, table === 'envsync_projects' ? 'id' : 'project', project)));

test('deleting a project removes its metadata and records who did it, and only administrators may', async () => {
  const id = await company();
  const projects = postgresProjects(store);
  assert.deepEqual(await projects.remove('maint', 'pa' + id), {decision: 'forbid'});
  assert.deepEqual(await projects.remove('stranger', 'pa' + id), {decision: 'hide'});
  assert.deepEqual(await kept('pa' + id), [1, 1, 1, 1]);
  assert.deepEqual(await projects.remove('admin', 'pa' + id), {decision: 'allow'});
  assert.deepEqual(await kept('pa' + id), [0, 0, 0, 0]);
  assert.deepEqual(await kept('pb' + id), [1, 1, 1, 1], 'another project is untouched');
  assert.deepEqual(await projects.remove('admin', 'pa' + id), {decision: 'hide'});
  assert.equal(await count('envsync_activity', 'action', 'project.deleted'), 1);
});

test('deleting a workspace deletes its projects and its places, not other workspaces', async () => {
  const id = await company();
  const spaces = postgresWorkspaces(store);
  assert.deepEqual(await spaces.remove('maint', 'a' + id), {decision: 'forbid'});
  assert.deepEqual(await spaces.remove('admin', 'a' + id), {decision: 'allow'});
  assert.deepEqual(await kept('pa' + id), [0, 0, 0, 0]);
  assert.deepEqual(await kept('pb' + id), [1, 1, 1, 1]);
  assert.equal(await count('envsync_workspaces', 'organization_id', id), 1);
  assert.equal(await count('envsync_workspace_members', 'organization_id', id), 0);
});

test('deleting an organization removes everything in it, and only its owner may', async () => {
  const id = await company();
  const orgs = postgresOrganizations(store);
  assert.deepEqual(await orgs.remove('admin', id), {decision: 'forbid'});
  assert.deepEqual(await orgs.remove('stranger', id), {decision: 'hide'});
  assert.deepEqual(await orgs.remove('owner', id), {decision: 'allow'});
  for (const project of ['pa' + id, 'pb' + id]) assert.deepEqual(await kept(project), [0, 0, 0, 0]);
  for (const table of ['envsync_organizations', 'envsync_workspaces', 'envsync_members']) assert.equal(await count(table, table === 'envsync_organizations' ? 'id' : 'organization_id', id), 0);
  assert.deepEqual(await orgs.remove('owner', id), {decision: 'hide'});
  assert.equal(await count('envsync_activity', 'organization_id', id) > 0, true, 'the record that it was deleted stays');
});

test('migrating again never restores a deleted project, and its file credentials are refused', async () => {
  const entry = {id: 'billing', organization: 'Acme ' + ++n, workspace: 'Core'};
  assert.deepEqual(await seedProjects(store, [entry]), ['billing']);
  const directory = postgresDirectory(store);
  assert.equal(await directory.acceptsFileCredentials('billing'), true);
  assert.equal(await directory.acceptsFileCredentials('never-heard-of'), true, 'today\'s behaviour for a project the directory does not know');
  const {rows: [org]} = await sql('SELECT organization_id AS id FROM envsync_projects WHERE id = $1', ['billing']);
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, 'owner', 'owner')", [org.id]);
  assert.deepEqual(await postgresProjects(store).remove('owner', 'billing'), {decision: 'allow'});
  assert.equal(await directory.acceptsFileCredentials('billing'), false);
  assert.deepEqual(await seedProjects(store, [entry]), [], 'seeding again adds nothing');
  assert.equal(await count('envsync_projects', 'id', 'billing'), 0);
  assert.equal(await directory.acceptsFileCredentials('billing'), false);
});
