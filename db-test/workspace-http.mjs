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

test('workspaces and their people go through the routes, and an outsider sees nothing', async () => {
  const ann = await person('Annw');
  const org = await (await ann.post('/v1/organizations', {name: 'Works'})).json();
  const bob = await person('Bobw');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, bobId]);
  const made = await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Payments', description: 'Money'});
  assert.equal(made.status, 201);
  const space = await made.json();
  assert.equal((await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Payments'})).status, 409);
  assert.equal((await bob.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Mine'})).status, 403);
  assert.equal((await bob.get('/v1/workspaces/' + space.id)).status, 404, 'a member not in it cannot tell it exists');
  assert.equal((await ann.send('PUT', '/v1/workspaces/' + space.id + '/members/' + bobId, {role: 'viewer'})).status, 200);
  assert.equal((await (await bob.get('/v1/workspaces/' + space.id)).json()).role, 'viewer');
  assert.equal((await bob.send('PATCH', '/v1/workspaces/' + space.id, {name: 'X'})).status, 403);
  assert.deepEqual((await (await ann.get('/v1/workspaces/' + space.id + '/members')).json()).items.map(item => item.role), ['viewer']);
  assert.equal((await ann.send('DELETE', '/v1/workspaces/' + space.id + '/members/' + bobId)).status, 200);
  assert.equal((await bob.get('/v1/workspaces/' + space.id)).status, 404);
  const outsider = await person('Outw');
  assert.equal((await outsider.get('/v1/workspaces/' + space.id)).status, 404);
  assert.equal((await outsider.get('/v1/organizations/' + org.id + '/workspaces')).status, 404);
});
