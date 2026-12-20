import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, origin, stopAll, strong} from './lib/accounts-server.mjs';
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
  assert.equal((await app.post('/auth/register', {email: name.toLowerCase() + '@example.test', name, password: strong})).status, 201);
  app.id = (await (await app.get('/v1/me')).json()).id;
  return app;
}

test('an owner makes, lists and revokes invitations through the routes; a member and an outsider cannot', async () => {
  const ann = await person('Anninv');
  const org = await (await ann.post('/v1/organizations', {name: 'Invites'})).json();
  const bob = await person('Bobinv');
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, bob.id]);
  const outsider = await person('Outinv');
  const base = '/v1/organizations/' + org.id + '/invitations';

  const made = await ann.post(base, {maxUses: 3, expiresInHours: 2});
  assert.equal(made.status, 201);
  const item = await made.json();
  assert.match(item.code, /^join-/);
  assert.equal(item.link, origin + '/#/join/' + item.code);
  const listed = await (await ann.get(base)).json();
  assert.deepEqual(listed.items.map(entry => [entry.id, entry.status, entry.maxUses, entry.createdByName]), [[item.id, 'open', 3, 'Anninv']]);
  assert.equal(JSON.stringify(listed).includes(item.code), false, 'a code is shown only when it is made');

  assert.equal((await bob.post(base, {})).status, 403);
  assert.equal((await bob.get(base)).status, 403);
  assert.equal((await outsider.post(base, {})).status, 404);
  assert.equal((await outsider.send('DELETE', base + '/' + item.id)).status, 404);
  assert.equal((await ann.post(base, {role: 'owner'})).status, 400);

  assert.equal((await ann.send('DELETE', base + '/' + item.id)).status, 200);
  assert.equal((await ann.send('DELETE', base + '/missing')).status, 404);
  assert.equal((await (await ann.get(base)).json()).items[0].status, 'revoked');
});
