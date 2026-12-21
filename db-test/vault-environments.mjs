import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresEnvironments} from '../src/server/environments.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresSessions, sessionCookieName} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, stopAll} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let app;
let plain;
const people = {};
const reader = 'r'.repeat(32);
const writer = 'w'.repeat(32);
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true});
  store = postgresStore(db.runtime());
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('o1', 'acme', 'Acme')");
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w1', 'o1', 'payments')");
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('billing', 'o1', 'w1', 'billing')");
  const make = async (name, role, workspaceRole) => {
    await sql('INSERT INTO envsync_users(id, name) VALUES ($1, $2)', [name, name]);
    if (role) await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES (\'o1\', $1, $2)', [name, role]);
    if (workspaceRole) await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('w1', 'o1', $1, $2)", [name, workspaceRole]);
    people[name] = await postgresSessions(store).create(name);
  };
  await make('owner', 'owner');
  await make('maintainer', 'member', 'maintainer');
  await make('consumer', 'member', 'consumer');
  await make('viewer', 'member', 'viewer');
  await make('outsider', null);
  const projects = new Map([['billing', {reader, writer}]]);
  app = await boot(store, {vault: {environments: postgresEnvironments(store)}, projects});
  plain = await boot(store, {projects});
});
after(async () => {
  await stopAll();
  await db.drop();
});

const as = (who, path, method = 'GET', body = undefined) => {
  app.jar.clear();
  if (who) app.jar.set(sessionCookieName, people[who]);
  return method === 'GET' ? app.get(path) : app.send(method, path, body);
};
const base = '/v1/projects/billing/environments';

test('a maintainer makes, renames, retargets and deletes an environment, and each change is in the activity', async () => {
  const made = await as('maintainer', base, 'POST', {name: 'Staging EU', targets: ['web/staging', 'api/staging']});
  assert.equal(made.status, 201);
  const item = await made.json();
  assert.equal(item.slug, 'staging-eu');
  assert.deepEqual(item.targets, ['api/staging', 'web/staging']);
  assert.equal(item.keys, 0);
  const renamed = await as('maintainer', base + '/staging-eu', 'PATCH', {name: 'Staging', targets: ['web/staging']});
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), {...item, name: 'Staging', targets: ['web/staging'], updatedAt: (await (await as('maintainer', base + '/staging-eu')).json()).updatedAt});
  assert.equal((await as('maintainer', base + '/staging-eu', 'DELETE')).status, 200);
  assert.equal((await as('maintainer', base + '/staging-eu')).status, 404);
  assert.equal((await as('maintainer', base + '/staging-eu', 'DELETE')).status, 404);
  const log = await (await as('maintainer', '/v1/projects/billing/activity')).json();
  assert.deepEqual(log.items.filter(entry => entry.action.startsWith('environment.')).map(entry => entry.action).reverse(),
    ['environment.created', 'environment.updated', 'environment.deleted']);
  const entry = log.items.find(entry => entry.action === 'environment.created');
  assert.deepEqual(entry.actor, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  assert.equal(entry.subject.label, 'Staging EU');
  const org = await db.admin.query("SELECT 1 FROM envsync_activity WHERE organization_id = 'o1' AND action = 'environment.created'");
  assert.equal(org.rowCount, 1, 'the organization ledger names it too');
});

test('a viewer and a consumer list names and cannot change them, and a stranger cannot tell the project exists', async () => {
  for (const who of ['viewer', 'consumer']) {
    assert.equal((await as(who, base)).status, 200);
    assert.equal((await as(who, base, 'POST', {name: 'Nope'})).status, 403, who);
  }
  assert.equal((await as('outsider', base)).status, 404);
  assert.equal((await as('outsider', base, 'POST', {name: 'Nope'})).status, 404);
  assert.equal((await as(null, base)).status, 401);
  assert.equal((await as('owner', '/v1/projects/nothing/environments')).status, 404);
});

test('a file credential may list names as a reader and can never change an environment', async () => {
  assert.equal((await fetch(app.base + base, {headers: {authorization: 'Bearer ' + reader}})).status, 200);
  assert.equal((await fetch(app.base + base, {headers: {authorization: 'Bearer ' + writer}})).status, 401);
  for (const token of [reader, writer]) {
    const headers = {authorization: 'Bearer ' + token};
    assert.equal((await fetch(app.base + base, {method: 'POST', headers: {...headers, 'content-type': 'application/json'}, body: '{"name":"X"}'})).status, 401);
  }
});

test('an access key lists names with reports:read and cannot change environments, whatever else it may do', async () => {
  const owner = await postgresSessions(store).create('owner');
  app.jar.set(sessionCookieName, owner);
  const read = (await (await app.post('/v1/me/keys', {name: 'Read', permissions: ['reports:read']})).json()).key;
  const write = (await (await app.post('/v1/me/keys', {name: 'Write', permissions: ['values:write']})).json()).key;
  app.jar.clear();
  const call = (key, method = 'GET', body = undefined) => fetch(app.base + base, {method, headers: {authorization: 'Bearer ' + key, ...(body ? {'content-type': 'application/json'} : {})}, body: body && JSON.stringify(body)});
  assert.equal((await call(read)).status, 200);
  assert.equal((await call(read, 'POST', {name: 'Nope'})).status, 403);
  assert.equal((await call(write)).status, 403, 'a key that cannot read names gets none');
  assert.equal((await call(write, 'POST', {name: 'Nope'})).status, 403);
});

test('bad input, a repeated address and a target another environment holds are refused with a code', async () => {
  const post = body => as('owner', base, 'POST', body);
  for (const [body, code] of [[{}, 'name'], [{name: ''}, 'name'], [{name: '!!!'}, 'slug'], [{name: 'X', slug: 'Bad Slug'}, 'slug'], [{name: 'X', targets: ['nocomponent']}, 'targets'], [{name: 'X', targets: 'web/x'}, 'targets']]) {
    const answer = await post(body);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal((await answer.json()).code, code);
  }
  assert.equal((await post({name: 'Dev', targets: ['web/development']})).status, 201);
  const again = await post({name: 'Dev'});
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'slug_taken');
  const taken = await post({name: 'Other', targets: ['web/development']});
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).code, 'target_taken');
  assert.equal((await as('owner', base + '/other')).status, 404, 'a refused environment leaves nothing behind');
  assert.equal((await as('owner', base + '/dev', 'PATCH', {})).status, 400);
  assert.equal((await as('owner', base + '/dev', 'PUT', {name: 'x'})).status, 405);
});

test('parallel creation cannot pass 20 environments', async () => {
  const have = (await (await as('owner', base)).json()).items.length;
  const answers = await Promise.all(Array.from({length: 25}, (_, index) => as('owner', base, 'POST', {name: 'Bulk ' + index}).then(response => response.status)));
  assert.equal(answers.filter(status => status === 201).length, 20 - have);
  assert.ok(answers.every(status => status === 201 || status === 409));
  assert.equal((await (await as('owner', base)).json()).items.length, 20);
});

test('without the vault these routes do not exist', async () => {
  const response = await plain.get(base);
  assert.equal(response.status, 404);
});
