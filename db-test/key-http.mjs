import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, stopAll, strong} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
});
after(async () => {
  await stopAll();
  await db.drop();
});

async function person(name, options = {}) {
  const app = await boot(store, options);
  assert.equal((await app.post('/auth/register', {email: name.toLowerCase() + '@example.test', name, password: strong})).status, 201);
  return app;
}
const bearer = key => ({authorization: 'Bearer ' + key});
/** A request with a key and no cookie, as a pipeline makes it. */
const withKey = (app, method, path, key, extra = {}) => fetch(app.base + path, {method, headers: {...bearer(key), ...extra}});

/** An organization with a workspace and a project that has the id "billing", which the test server also lists in its projects file. */
async function setup(owner, id = 'billing') {
  const org = await (await owner.post('/v1/organizations', {name: 'Keys ' + Math.random().toString(36).slice(2, 8)})).json();
  const space = await (await owner.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Core'})).json();
  // The id is unique across organizations, so a project of an earlier test is removed first.
  await db.admin.query('DELETE FROM envsync_projects WHERE id = $1', [id]);
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'Billing')", [id, org.id, space.id]);
  return {org, space};
}

test('a personal key is made once, works for the project routes, is limited by its permissions, and fails after it is revoked', async () => {
  const ann = await person('Annk');
  await setup(ann);
  const made = await ann.post('/v1/me/keys', {name: 'Laptop', permissions: ['reports:read']});
  assert.equal(made.status, 201);
  const key = await made.json();
  assert.match(key.key, /^esk1_[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(await (await ann.get('/v1/me/keys')).json()).includes(key.key.slice(5)), false, 'a list never carries the key');
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', key.key)).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/activity', key.key)).status, 403, 'not given that permission');
  assert.equal((await withKey(ann, 'GET', '/v1/projects/nothing/scans', key.key)).status, 404);
  assert.equal((await ann.send('DELETE', '/v1/me/keys/' + key.id)).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', key.key)).status, 401, 'a revoked key fails on its next request');
});

test('a key never exceeds what its owner can do now: a person who leaves takes their key\'s reach with them', async () => {
  const ann = await person('Anne');
  const {org} = await setup(ann);
  const bob = await person('Bobe');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [org.id, bobId]);
  const key = await (await bob.post('/v1/me/keys', {name: 'Admin', permissions: ['reports:read', 'policy:write']})).json();
  assert.equal((await withKey(bob, 'GET', '/v1/projects/billing/activity', key.key)).status, 200);
  assert.equal((await ann.send('PATCH', '/v1/organizations/' + org.id + '/members/' + bobId, {role: 'member'})).status, 200);
  assert.equal((await withKey(bob, 'GET', '/v1/projects/billing/scans', key.key)).status, 404, 'a plain member in no workspace cannot see the project, nor can the key');
  assert.equal((await ann.send('DELETE', '/v1/organizations/' + org.id + '/members/' + bobId)).status, 200);
  assert.equal((await withKey(bob, 'GET', '/v1/projects/billing/scans', key.key)).status, 404);
});

test('a service key is made by a maintainer, reaches its project, is revoked with its maker on request, and is recorded in activity', async () => {
  const ann = await person('Anns');
  const {org} = await setup(ann);
  assert.equal((await ann.post('/v1/projects/billing/keys', {name: 'x', permissions: []})).status, 400);
  const made = await (await ann.post('/v1/projects/billing/keys', {name: 'Pipeline', permissions: ['reports:write']})).json();
  assert.equal(made.kind, 'service');
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', made.key)).status, 403, 'it was only given publishing');
  const listed = await (await ann.get('/v1/projects/billing/keys')).json();
  assert.deepEqual(listed.items.map(item => item.name), ['Pipeline']);
  const bob = await person('Bobs');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  assert.equal((await bob.post('/v1/projects/billing/keys', {name: 'No', permissions: ['reports:read']})).status, 404, 'a stranger cannot tell the project exists');
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [org.id, bobId]);
  const theirs = await (await bob.post('/v1/projects/billing/keys', {name: 'Bobs key', permissions: ['reports:read']})).json();
  const prompt = await (await ann.get('/v1/organizations/' + org.id + '/members/' + bobId + '/service-keys')).json();
  assert.deepEqual(prompt.items.map(item => item.name), ['Bobs key']);
  assert.equal((await ann.send('DELETE', '/v1/organizations/' + org.id + '/members/' + bobId + '?revokeKeys=true')).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', theirs.key)).status, 401);
  const kept = await (await ann.get('/v1/projects/billing/activity?action=key.created')).json();
  assert.equal(kept.items.length, 2);
  assert.equal(JSON.stringify(kept).includes(made.key.slice(5)), false, 'activity never holds a key');
  assert.equal((await ann.send('DELETE', '/v1/projects/billing/keys/' + made.id)).status, 200);
  assert.equal((await ann.send('DELETE', '/v1/projects/billing/keys/' + made.id)).status, 200, 'again is not an error');
});

test('turning off file credentials refuses them for that project only, and keys keep working', async () => {
  const ann = await person('Annf');
  await setup(ann);
  const key = await (await ann.post('/v1/projects/billing/keys', {name: 'CI', permissions: ['reports:read']})).json();
  const reader = 'r'.repeat(32);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', reader)).status, 200);
  assert.equal((await ann.send('PUT', '/v1/projects/billing/file-credentials', {accept: false})).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', reader)).status, 401);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', key.key)).status, 200);
  assert.equal((await ann.send('PUT', '/v1/projects/billing/file-credentials', {accept: true})).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', reader)).status, 200);
});

test('turning off one project\'s file credentials leaves another project\'s working', async () => {
  const projects = new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}], ['payments', {reader: 'p'.repeat(32), writer: 'q'.repeat(32)}]]);
  const ann = await person('Annp', {projects});
  await setup(ann);
  const other = 'p'.repeat(32);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/payments/scans', other)).status, 200, 'the second project is in the file and not in the dashboard');
  assert.equal((await ann.send('PUT', '/v1/projects/billing/file-credentials', {accept: false})).status, 200);
  assert.equal((await withKey(ann, 'GET', '/v1/projects/billing/scans', 'r'.repeat(32))).status, 401, 'the project that was turned off refuses its own');
  assert.equal((await withKey(ann, 'GET', '/v1/projects/payments/scans', other)).status, 200, 'the other project keeps working');
  assert.equal((await withKey(ann, 'GET', '/v1/projects/payments/scans', 'r'.repeat(32))).status, 401, 'and credentials are not shared between projects');
});

test('making keys is limited per person, and the answer says when to retry', async () => {
  const ann = await person('Annl');
  const answers = [];
  for (let n = 0; n < 12; n++) answers.push(await ann.post('/v1/me/keys', {name: 'k' + n, permissions: ['reports:read']}));
  assert.deepEqual(answers.slice(0, 10).map(answer => answer.status), Array(10).fill(201));
  assert.equal(answers[10].status, 429);
  assert.ok(Number(answers[10].headers.get('retry-after')) > 0);
  const other = await person('Annm');
  assert.equal((await other.post('/v1/me/keys', {name: 'k', permissions: ['reports:read']})).status, 201, 'another person is not limited');
});
