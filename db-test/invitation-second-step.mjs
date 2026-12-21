import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {base32Decode, hotp, stepAt} from '../src/server/totp.mjs';
import {boot, stopAll, strong} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let factors;
let clock = Date.now();
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  factors = postgresFactors(store, createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}})), () => clock);
});
after(async () => {
  await stopAll();
  await db.drop();
});

const through = async (app, claims, body) => {
  const started = await app.post('/auth/oidc/start', body);
  const location = new URL((await started.json()).url);
  app.nonce = location.searchParams.get('nonce');
  app.claims = claims;
  return app.get('/auth/callback?code=c&state=' + location.searchParams.get('state'));
};
const member = async (org, subject) => (await db.admin.query(`SELECT 1 FROM envsync_members m JOIN envsync_identities i ON i.user_id = m.user_id WHERE m.organization_id = $1 AND i.subject = $2`, [org, subject])).rowCount === 1;

test('a provider sign-in invitation is accepted only after the second step succeeds', async () => {
  const ann = await boot(store, {signup: 'open', factors});
  assert.equal((await ann.post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong})).status, 201);
  const org = await (await ann.post('/v1/organizations', {name: 'Second Step Org'})).json();
  const invitation = async () => (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json());
  const uses = async id => (await db.admin.query('SELECT uses FROM envsync_invitations WHERE id = $1', [id])).rows[0].uses;

  // A person with an authenticator, who first signed in through the provider without an invitation.
  const app = await boot(store, {signup: 'open', factors});
  const claims = {sub: 'guarded', email: 'guarded@example.test', email_verified: true, name: 'Gus Guarded'};
  assert.equal((await through(app, claims, {})).status, 303);
  const begun = await (await app.post('/v1/me/factors/authenticator')).json();
  const key = base32Decode(begun.secret);
  assert.equal((await app.post('/v1/me/factors/authenticator/confirm', {code: hotp(key, stepAt(clock))})).status, 200);
  app.jar.clear();

  const first = await invitation();
  const callback = await through(app, claims, {invitation: first.code});
  assert.equal(callback.headers.get('location'), '/?second-step=1');
  assert.deepEqual([await member(org.id, 'guarded'), await uses(first.id)], [false, 0], 'the first step alone joins nothing');
  assert.equal(app.jar.has('__Host-envsync'), false, 'and starts no session');

  const wrong = await app.post('/auth/second', {code: '000000'});
  assert.equal(wrong.status, 401);
  assert.deepEqual([await member(org.id, 'guarded'), await uses(first.id)], [false, 0], 'a wrong code joins nothing');

  const right = await app.post('/auth/second', {code: hotp(key, stepAt(clock) + 1)});
  assert.equal(right.status, 200);
  const body = await right.json();
  assert.equal(body.query, '?joined=' + encodeURIComponent(org.address));
  assert.equal('invitation' in body, false, 'the waiting invitation is not sent to the browser');
  assert.deepEqual([await member(org.id, 'guarded'), await uses(first.id)], [true, 1]);

  // A code revoked while the second step was waiting is reported, and the person still signs in.
  clock += 120000;
  app.jar.clear();
  const second = await invitation();
  await through(app, claims, {invitation: second.code});
  await ann.send('DELETE', '/v1/organizations/' + org.id + '/invitations/' + second.id);
  const late = await app.post('/auth/second', {code: hotp(key, stepAt(clock))});
  assert.equal(late.status, 200);
  assert.equal((await late.json()).query, '?invitation=invalid');
  assert.ok(app.jar.get('__Host-envsync'));
});
