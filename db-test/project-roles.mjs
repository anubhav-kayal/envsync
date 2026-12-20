import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresDirectory} from '../src/server/directory.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {sessionCookieName, postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';
import {boot, stopAll} from './lib/accounts-server.mjs';

let db;
let store;
let app;
const people = {};
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('o1', 'acme', 'Acme'), ('o2', 'other', 'Other')");
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w1', 'o1', 'payments'), ('w2', 'o2', 'tools')");
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name, restricted) VALUES ('billing', 'o1', 'w1', 'billing', false), ('secret', 'o1', 'w1', 'secret', true), ('toolbox', 'o2', 'w2', 'toolbox', false)");
  const make = async (name, org, role, workspaceRole, listed = false) => {
    await sql('INSERT INTO envsync_users(id, name) VALUES ($1, $2)', [name, name]);
    if (org) await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [org, name, role]);
    if (workspaceRole) await sql('INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)', ['w1', org, name, workspaceRole]);
    if (listed) await sql("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ('secret', 'w1', $1, $2)", [org, name]);
    people[name] = await postgresSessions(store).create(name);
  };
  await make('owner', 'o1', 'owner');
  await make('admin', 'o1', 'administrator');
  await make('maintainer', 'o1', 'member', 'maintainer');
  await make('consumer', 'o1', 'member', 'consumer');
  await make('viewer', 'o1', 'member', 'viewer');
  await make('listed', 'o1', 'member', 'viewer', true);
  await make('outsider', null);
  app = await boot(store);
});
after(async () => {
  await stopAll();
  await db.drop();
});

const as = (who, path, method = 'GET', body = undefined, headers = {}) => {
  app.jar.clear();
  if (who) app.jar.set(sessionCookieName, people[who]);
  return method === 'GET' ? app.get(path) : app.send(method, path, body, headers);
};
const merge = {'content-type': 'application/merge-patch+json', 'if-match': '"0"'};

test('the directory gives each role its own reach on one project', async () => {
  const directory = postgresDirectory(store);
  const roleOf = async (user, project) => (await directory.roleOf(user, project))?.role ?? null;
  assert.equal(await roleOf('owner', 'billing'), 'owner');
  assert.equal(await roleOf('admin', 'secret'), 'administrator', 'administrators see restricted projects');
  assert.equal(await roleOf('maintainer', 'billing'), 'maintainer');
  assert.equal(await roleOf('consumer', 'billing'), 'consumer');
  assert.equal(await roleOf('viewer', 'secret'), null, 'a member not listed for a restricted project cannot see it');
  assert.equal(await roleOf('listed', 'secret'), 'viewer');
  assert.equal(await roleOf('owner', 'toolbox'), null, 'another organization');
  assert.equal(await roleOf('outsider', 'billing'), null);
});

test('reading reports follows the role, and a hidden project answers exactly like a missing one', async () => {
  for (const who of ['owner', 'admin', 'maintainer', 'consumer', 'viewer']) {
    assert.equal((await as(who, '/v1/projects/billing/scans')).status, 200, who);
  }
  assert.equal((await as(null, '/v1/projects/billing/scans')).status, 401, 'nobody signed in');
  const hidden = await as('viewer', '/v1/projects/secret/scans');
  const missing = await as('viewer', '/v1/projects/no-such-project/scans');
  const foreign = await as('owner', '/v1/projects/toolbox/scans');
  assert.equal(hidden.status, 404);
  assert.equal((await as('outsider', '/v1/projects/billing/scans')).status, 404);
  const bodies = await Promise.all([hidden, missing, foreign].map(async response => [response.status, await response.text()]));
  assert.deepEqual(bodies[0], bodies[1]);
  assert.deepEqual(bodies[0], bodies[2]);
  assert.equal((await as('listed', '/v1/projects/secret/scans')).status, 200);
});

test('policy and activity need the maintainer role, and a person\'s edit is recorded with them', async () => {
  const path = '/v1/projects/billing/policy';
  assert.equal((await as('viewer', path)).status, 200, 'anyone who can see the project reads its policy');
  assert.equal((await as('viewer', path, 'PATCH', {mode: 'blocking'}, merge)).status, 403);
  assert.equal((await as('consumer', '/v1/projects/billing/activity')).status, 403);
  assert.equal((await as('maintainer', '/v1/projects/billing/activity')).status, 200);
  const foreignOrigin = await as('maintainer', path, 'PATCH', {mode: 'blocking'}, {...merge, origin: 'https://evil.example.test'});
  assert.equal(foreignOrigin.status, 401, 'a cookie change from another origin is refused as unauthenticated');
  const edited = await as('maintainer', path, 'PATCH', {mode: 'blocking'}, merge);
  assert.equal(edited.status, 200);
  const {rows} = await db.admin.query("SELECT actor_kind, actor_id, actor_label FROM envsync_activity WHERE action = 'policy.updated' AND project = 'billing'");
  assert.deepEqual(rows, [{actor_kind: 'person', actor_id: 'maintainer', actor_label: 'maintainer'}]);
});

test('a session cannot publish, and a file credential still reads', async () => {
  const post = await as('owner', '/v1/projects/billing/scans', 'POST', {version: 1, revision: 'a'.repeat(40), findings: [], checks: []},
    {'idempotency-key': '24a5fb33-3666-4d73-8dd1-81f5e46e30e8'});
  assert.equal(post.status, 401);
  const reader = await fetch(app.base + '/v1/projects/billing/scans', {headers: {authorization: 'Bearer ' + 'r'.repeat(32)}});
  assert.equal(reader.status, 200);
});
