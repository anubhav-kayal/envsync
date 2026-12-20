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

/** A browser with a person registered and signed in. */
async function person(name) {
  const app = await boot(store);
  const made = await app.post('/auth/register', {email: name.toLowerCase() + '@example.test', name, password: strong});
  assert.equal(made.status, 201);
  return app;
}

test('a person makes, reads, renames and re-addresses an organization through the routes', async () => {
  const ann = await person('Ann');
  assert.deepEqual(await (await ann.get('/v1/organizations')).json(), {items: []});
  const made = await ann.post('/v1/organizations', {name: 'Acme Payments'});
  assert.equal(made.status, 201);
  const org = await made.json();
  assert.equal(org.address, 'acme-payments');
  assert.equal(org.role, 'owner');
  assert.equal((await ann.send('PATCH', '/v1/organizations/' + org.id, {name: 'Acme', address: 'acme'})).status, 200);
  const read = await (await ann.get('/v1/organizations/' + org.id)).json();
  assert.deepEqual([read.name, read.address, read.role], ['Acme', 'acme', 'owner']);
  assert.equal((await ann.post('/v1/organizations', {name: 'Again', address: 'acme'})).status, 409);
});

test('another person finds nothing, and cannot tell a real organization from a made-up one', async () => {
  const ann = await person('Anne');
  const bob = await person('Bob');
  const org = await (await ann.post('/v1/organizations', {name: 'Private'})).json();
  const real = await bob.get('/v1/organizations/' + org.id);
  const fake = await bob.get('/v1/organizations/nothing-here');
  assert.equal(real.status, 404);
  assert.deepEqual(await real.json(), await fake.json());
  assert.equal((await bob.send('PATCH', '/v1/organizations/' + org.id, {name: 'Mine now'})).status, 404);
  assert.deepEqual(await (await bob.get('/v1/organizations')).json(), {items: []});
  assert.equal((await (await ann.get('/v1/organizations/' + org.id)).json()).name, 'Private');
});

test('a person who has not signed in gets 401, and a change from another origin is refused', async () => {
  await db.admin.query('DELETE FROM envsync_limits');
  const ann = await person('Anna');
  const out = await boot(store);
  assert.equal((await out.get('/v1/organizations')).status, 401);
  assert.equal((await out.post('/v1/organizations', {name: 'X'})).status, 401);
  assert.equal((await ann.post('/v1/organizations', {name: 'X'}, {origin: 'https://evil.example.test'})).status, 403);
});

test('ownership moves through the route, and the old owner is then an administrator', async () => {
  const ann = await person('Annt');
  const org = await (await ann.post('/v1/organizations', {name: 'Handover'})).json();
  const bob = await person('Bobt');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, bobId]);
  assert.equal((await bob.post('/v1/organizations/' + org.id + '/transfer', {userId: bobId})).status, 403, 'a member cannot take it');
  const moved = await ann.post('/v1/organizations/' + org.id + '/transfer', {userId: bobId});
  assert.equal(moved.status, 200);
  assert.equal((await moved.json()).role, 'administrator');
  assert.equal((await (await bob.get('/v1/organizations/' + org.id)).json()).role, 'owner');
  assert.equal((await ann.post('/v1/organizations/' + org.id + '/transfer', {userId: bobId})).status, 403, 'it cannot be done twice');
});

test('people are listed, re-roled, removed and leave through the routes', async () => {
  const ann = await person('Annm');
  const org = await (await ann.post('/v1/organizations', {name: 'Crew'})).json();
  const bob = await person('Bobm');
  const cat = await person('Catm');
  const ids = {};
  for (const [name, app] of [['bob', bob], ['cat', cat]]) ids[name] = (await (await app.get('/v1/me')).json()).id;
  for (const id of Object.values(ids)) await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, id]);
  const base = '/v1/organizations/' + org.id;
  const listed = await (await ann.get(base + '/members')).json();
  assert.deepEqual(listed.items.map(item => item.role), ['owner', 'member', 'member']);
  assert.equal((await bob.get(base + '/members')).status, 403, 'a member does not see the list');
  assert.equal((await ann.send('PATCH', base + '/members/' + ids.bob, {role: 'administrator'})).status, 200);
  assert.equal((await bob.send('PATCH', base + '/members/' + ids.cat, {role: 'administrator'})).status, 403, 'an administrator cannot make another');
  assert.equal((await bob.send('DELETE', base + '/members/' + ids.cat)).status, 200);
  assert.equal((await cat.get(base)).status, 404, 'the removed person sees nothing');
  assert.equal((await ann.post(base + '/leave')).status, 400, 'the owner must transfer first');
  assert.equal((await bob.post(base + '/leave')).status, 200);
  assert.equal((await bob.get(base)).status, 404);
  assert.deepEqual((await (await ann.get(base + '/members')).json()).items.map(item => item.role), ['owner']);
});

test('the record of everything in an organization is read by administrators and the owner only, with filters and pages', async () => {
  await db.admin.query('DELETE FROM envsync_limits');
  const ann = await person('Annl');
  const org = await (await ann.post('/v1/organizations', {name: 'Ledgered'})).json();
  const bob = await person('Bobbie');
  const stranger = await person('Strange');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, bobId]);
  const base = '/v1/organizations/' + org.id;
  await ann.send('PATCH', base, {name: 'Ledgered Ltd'});
  await ann.send('PATCH', base + '/members/' + bobId, {role: 'administrator'});
  await ann.send('PATCH', base + '/members/' + bobId, {role: 'member'});

  const all = await (await ann.get(base + '/activity')).json();
  assert.deepEqual(all.items.map(item => item.action), ['member.role_changed', 'member.role_changed', 'organization.renamed', 'organization.created']);
  assert.equal(all.items[0].actor.label, 'Annl');
  assert.equal(all.next, null);
  const page = await (await ann.get(base + '/activity?limit=2')).json();
  assert.equal(page.items.length, 2);
  assert.ok(page.next);
  assert.deepEqual((await (await ann.get(base + '/activity?limit=2&before=' + page.next)).json()).items.map(item => item.action), ['organization.renamed', 'organization.created']);
  assert.deepEqual((await (await ann.get(base + '/activity?action=organization.renamed')).json()).items.length, 1);
  assert.equal((await ann.get(base + '/activity?limit=0')).status, 400);
  assert.equal((await ann.get(base + '/activity?bogus=1')).status, 400);

  assert.equal((await bob.get(base + '/activity')).status, 403, 'a plain member may not read it');
  assert.equal((await stranger.get(base + '/activity')).status, 404, 'a stranger cannot tell the organization exists');
  assert.equal((await stranger.get('/v1/organizations/nothing-here/activity')).status, 404);
  const {rows} = await db.admin.query('SELECT 1 FROM envsync_activity WHERE organization_id = $1', [org.id]);
  assert.equal(rows.length, 4, 'reading it records nothing');
  // An administrator reads it too.
  await ann.send('PATCH', base + '/members/' + bobId, {role: 'administrator'});
  assert.equal((await bob.get(base + '/activity')).status, 200);
});
