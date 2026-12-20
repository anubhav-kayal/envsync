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

test('with sign-up by invitation only, an invitation makes the account and the membership together, and a bad one makes neither', async () => {
  const ann = await person('Annreg');
  const org = await (await ann.post('/v1/organizations', {name: 'Registering'})).json();
  const make = async (body = {}) => (await (await ann.post('/v1/organizations/' + org.id + '/invitations', body)).json());
  const closed = await boot(store, {signup: 'invite'});
  const email = name => name + '@example.test';
  assert.equal((await closed.post('/auth/register', {email: email('nocode'), password: strong})).status, 403);

  const code = await make({role: 'administrator'});
  const joined = await closed.post('/auth/register', {email: email('invited'), name: 'Invited', password: strong, invitation: code.code});
  assert.equal(joined.status, 201);
  assert.deepEqual((await joined.json()).organization, {id: org.id, address: org.address, name: 'Registering', role: 'administrator'});
  assert.deepEqual((await (await closed.get('/v1/organizations')).json()).items.map(item => item.role), ['administrator']);

  const spent = await boot(store, {signup: 'invite'});
  const again = await spent.post('/auth/register', {email: email('second'), password: strong, invitation: code.code});
  assert.deepEqual([again.status, (await again.json()).code], [401, 'invitation']);
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_users WHERE sign_in_email = $1', [email('second')])).rowCount, 0, 'no account was made');
  const both = await spent.post('/auth/register', {email: email('both'), password: strong, invitation: 'join-AAAA-BBBB-CCCC-DDDD', code: 'AAAA-BBBB-CCCC-DDDD'});
  assert.equal(both.status, 400);

  const taken = await make();
  const clash = await spent.post('/auth/register', {email: email('invited'), password: strong, invitation: taken.code});
  assert.equal(clash.status, 409);
  assert.equal((await db.admin.query('SELECT uses FROM envsync_invitations WHERE id = $1', [taken.id])).rows[0].uses, 0, 'a clash on the address leaves the invitation usable');
});

test('two people registering with a one-use invitation at once: one account is made, the other leaves nothing', async () => {
  const ann = await person('Annrace');
  const org = await (await ann.post('/v1/organizations', {name: 'Racing'})).json();
  const code = (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json()).code;
  const browsers = await Promise.all([boot(store, {signup: 'invite'}), boot(store, {signup: 'invite'})]);
  const answers = await Promise.all(browsers.map((app, index) => app.post('/auth/register', {email: 'racer' + index + '@example.test', password: strong, invitation: code})));
  assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 401]);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_users WHERE sign_in_email LIKE 'racer%'")).rows[0].n, 1);
});
