import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, beforeEach, test} from 'node:test';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {hotp, stepAt} from '../src/server/totp.mjs';
import {boot as bootServer, strong, stopAll} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

const second = '__Host-envsync-second';
let db;
let store;
let factors;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  factors = postgresFactors(store, createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}})));
});
beforeEach(async () => {
  for (const table of ['envsync_users', 'envsync_challenges', 'envsync_limits']) await db.admin.query('DELETE FROM ' + table);
});
after(async () => {
  await stopAll();
  await db.drop();
});

const boot = () => bootServer(store, {factors});

/** An account that has an authenticator and recovery codes. `next()` is a code the app shows after the one that confirmed setup. */
async function enrolled(app, email = 'owner@example.test') {
  const made = await app.post('/auth/register', {email, name: 'Ola Owner', password: strong});
  assert.equal(made.status, 201);
  const {rows: [{id}]} = await db.admin.query('SELECT id FROM envsync_users WHERE sign_in_email = $1', [email]);
  const secret = await factors.totp.begin(id);
  assert.equal(await factors.totp.confirm(id, hotp(secret, stepAt(Date.now()))), 'done');
  const recovery = await factors.recovery.regenerate(id);
  await app.post('/auth/logout');
  app.jar.clear();
  return {id, recovery, next: () => hotp(secret, stepAt(Date.now()) + 1)};
}
/** Signs in with the password and returns the secret of the waiting second step. */
async function firstStep(app, email = 'owner@example.test') {
  const response = await app.post('/auth/password', {email, password: strong});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {second_step: true, methods: ['authenticator', 'recovery']});
  const secret = app.jar.get(second);
  assert.ok(secret && !app.jar.get('__Host-envsync'), 'only the half-signed-in cookie is set');
  return secret;
}

test('a person without a factor signs in as before, with factors on', async () => {
  const app = await boot();
  await app.post('/auth/register', {email: 'plain@example.test', name: 'Pia Plain', password: strong});
  app.jar.clear();
  const response = await app.post('/auth/password', {email: 'plain@example.test', password: strong});
  assert.deepEqual(await response.json(), {ok: true});
  assert.ok(app.jar.get('__Host-envsync') && !app.jar.get(second));
});

test('the half-signed-in state can only finish the second step', async () => {
  const app = await boot();
  await enrolled(app);
  await firstStep(app);
  for (const [method, path, body] of [['GET', '/v1/me'], ['GET', '/v1/me/sessions'], ['GET', '/v1/organizations'], ['PUT', '/v1/me/password', {current: strong, password: 'another long password'}],
    ['POST', '/v1/organizations', {name: 'Acme', address: 'acme'}], ['GET', '/v1/projects/billing'], ['GET', '/v1/projects/billing/people']]) {
    assert.equal((await app.send(method, path, body)).status, 401, method + ' ' + path);
  }
  assert.equal((await app.post('/auth/second', {})).status, 400);
});

test('a right code finishes sign-in with a session that records the second factor, and cannot be used again', async () => {
  const app = await boot();
  const person = await enrolled(app);
  await firstStep(app);
  const code = person.next();
  const done = await app.post('/auth/second', {code});
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), {ok: true});
  assert.ok(app.jar.get('__Host-envsync') && !app.jar.get(second), 'the half-signed-in cookie is gone');
  assert.equal((await app.get('/v1/me')).status, 200);
  assert.ok((await db.admin.query('SELECT second_factor_at FROM envsync_sessions WHERE user_id = $1', [person.id])).rows[0].second_factor_at);
  await app.post('/auth/logout');
  app.jar.clear();
  await firstStep(app);
  assert.equal((await app.post('/auth/second', {code})).status, 401, 'the same code a second time is refused');
});

test('two parallel requests cannot use one code, even from two waiting sign-ins', async () => {
  const app = await boot();
  const person = await enrolled(app);
  const first = await firstStep(app);
  app.jar.clear();
  const other = await firstStep(app);
  const code = person.next();
  const results = await Promise.all([first, other].map(secret => app.post('/auth/second', {code}, {cookie: second + '=' + secret})));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
});

test('five wrong codes end the waiting sign-in, and then even the right code needs the password again', async () => {
  const app = await boot();
  const person = await enrolled(app);
  await firstStep(app);
  for (let n = 0; n < 4; n++) {
    const wrong = await app.post('/auth/second', {code: '000000'});
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, 'code');
  }
  const last = await app.post('/auth/second', {code: '000000'});
  assert.equal((await last.json()).code, 'expired');
  assert.equal((await app.post('/auth/second', {code: person.next()})).status, 401);
  assert.equal((await db.admin.query("SELECT 1 FROM envsync_challenges WHERE purpose = 'second-step'")).rowCount, 0);
  await firstStep(app);
  assert.equal((await app.post('/auth/second', {code: person.next()})).status, 200, 'the password again starts a new wait');
});

test('a recovery code finishes sign-in once, says how many remain, and is spent once under concurrency', async () => {
  const app = await boot();
  const person = await enrolled(app);
  await firstStep(app);
  const done = await app.post('/auth/second', {recovery: person.recovery[0]});
  assert.deepEqual(await done.json(), {ok: true, recovery: {left: 7, low: false}});
  app.jar.clear();
  const [one, two] = [await firstStep(app), (app.jar.clear(), await firstStep(app))];
  const results = await Promise.all([one, two].map(secret => app.post('/auth/second', {recovery: person.recovery[1]}, {cookie: second + '=' + secret})));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
});

test('a provider sign-in also stops at the second step', async () => {
  const app = await boot();
  const person = await enrolled(app);
  await db.admin.query("INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ('https://login.example.test', 'subject-owner', $1)", [person.id]);
  const response = await app.signInWith({sub: 'subject-owner', email: 'owner@example.test', email_verified: true});
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/?second-step=1');
  assert.ok(app.jar.get(second) && !app.jar.get('__Host-envsync'));
  assert.equal((await app.get('/v1/me')).status, 401);
  assert.equal((await app.post('/auth/second', {code: person.next()})).status, 200);
  assert.equal((await app.get('/v1/me')).status, 200);
});

/** The factors with every authenticator code check counted. */
function counting() {
  const seen = {checks: 0};
  return {seen, factors: {...factors, totp: {...factors.totp, verify: (...args) => { seen.checks += 1; return factors.totp.verify(...args); }}}};
}

test('parallel wrong codes at one waiting sign-in are counted before they are checked', async () => {
  const {seen, factors: spied} = counting();
  const app = await bootServer(store, {factors: spied});
  await enrolled(app);
  const secret = await firstStep(app);
  const results = await Promise.all(Array.from({length: 50}, (_, n) => app.post('/auth/second', {code: String(100000 + n)}, {cookie: second + '=' + secret})));
  assert.ok(results.every(result => result.status === 401 || result.status === 429));
  assert.ok(seen.checks <= 5, seen.checks + ' codes were checked');
});
