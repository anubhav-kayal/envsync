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

test('projects are made, read and edited through the routes, and a stranger gets 404', async () => {
  const ann = await person('Annp');
  const org = await (await ann.post('/v1/organizations', {name: 'Builds'})).json();
  const space = await (await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Core'})).json();
  const made = await ann.post('/v1/workspaces/' + space.id + '/projects', {name: 'Billing API', description: 'Money'});
  assert.equal(made.status, 201);
  const project = await made.json();
  assert.match(project.id, /^billing-api-/);
  assert.equal((await ann.send('PATCH', '/v1/projects/' + project.id, {name: 'Billing'})).status, 200);
  assert.deepEqual((await (await ann.get('/v1/workspaces/' + space.id + '/projects')).json()).items.map(item => item.name), ['Billing']);
  assert.equal((await (await ann.get('/v1/projects/' + project.id)).json()).role, 'owner');
  const outsider = await person('Outp');
  assert.equal((await outsider.get('/v1/projects/' + project.id)).status, 404);
  assert.equal((await outsider.send('PATCH', '/v1/projects/' + project.id, {name: 'X'})).status, 404);
  assert.equal((await outsider.get('/v1/projects/nothing-here')).status, 404, 'the same answer for a project that does not exist');
});

test('deleting goes through the routes: a project, a workspace, then the organization, which needs a recent sign-in', async () => {
  const ann = await person('Anna');
  const org = await (await ann.post('/v1/organizations', {name: 'Gone Soon'})).json();
  const space = await (await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'One'})).json();
  const keep = await (await ann.post('/v1/workspaces/' + space.id + '/projects', {name: 'Keep'})).json();
  const drop = await (await ann.post('/v1/workspaces/' + space.id + '/projects', {name: 'Drop'})).json();
  const outsider = await person('Outa');
  assert.equal((await outsider.send('DELETE', '/v1/projects/' + drop.id)).status, 404);
  assert.equal((await ann.send('DELETE', '/v1/projects/' + drop.id)).status, 200);
  assert.equal((await ann.get('/v1/projects/' + drop.id)).status, 404);
  assert.equal((await outsider.send('DELETE', '/v1/workspaces/' + space.id)).status, 404);
  assert.equal((await ann.send('DELETE', '/v1/workspaces/' + space.id)).status, 200);
  assert.equal((await ann.get('/v1/projects/' + keep.id)).status, 404, 'its projects went with it');
  assert.equal((await outsider.send('DELETE', '/v1/organizations/' + org.id)).status, 404);
  assert.equal((await ann.send('DELETE', '/v1/organizations/' + org.id)).status, 200);
  assert.equal((await ann.get('/v1/organizations/' + org.id)).status, 404);
});

test('restricting and moving go through the routes, and a person not listed sees the project vanish', async () => {
  const ann = await person('Annr');
  const bob = await person('Bobr');
  const bobId = (await (await bob.get('/v1/me')).json()).id;
  const org = await (await ann.post('/v1/organizations', {name: 'Locks'})).json();
  await db.admin.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'member')", [org.id, bobId]);
  const first = await (await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'One'})).json();
  const second = await (await ann.post('/v1/organizations/' + org.id + '/workspaces', {name: 'Two'})).json();
  assert.equal((await ann.send('PUT', '/v1/workspaces/' + first.id + '/members/' + bobId, {role: 'viewer'})).status, 200);
  const project = await (await ann.post('/v1/workspaces/' + first.id + '/projects', {name: 'Vault'})).json();
  const base = '/v1/projects/' + project.id;
  assert.equal((await bob.get(base)).status, 200);
  assert.equal((await bob.send('PUT', base + '/restriction', {restricted: true})).status, 403);
  assert.equal((await ann.send('PUT', base + '/restriction', {restricted: true})).status, 200);
  assert.equal((await bob.get(base)).status, 404);
  assert.equal((await ann.send('PUT', base + '/people/' + bobId)).status, 200);
  assert.equal((await bob.get(base)).status, 200);
  assert.deepEqual((await (await ann.get(base + '/people')).json()).items.map(item => item.userId), [bobId]);
  assert.equal((await ann.post(base + '/move', {workspaceId: second.id})).status, 200);
  assert.equal((await bob.get(base)).status, 404, 'bob is not in the new workspace');
  assert.equal((await (await ann.get(base)).json()).workspaceId, second.id);
});
