import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, beforeEach, test} from 'node:test';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {base32Decode, hotp, stepAt} from '../src/server/totp.mjs';
import {boot as bootServer, strong, stopAll} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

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

const readKey = {name: 'CI', permissions: ['values:read']};

/** A signed-in account whose authenticator was set up through the routes. `code(n)` is what the app shows n steps from now. */
async function enrolled(app) {
  assert.equal((await app.post('/auth/register', {email: 'owner@example.test', name: 'Ola Owner', password: strong})).status, 201);
  const begun = await (await app.post('/v1/me/factors/authenticator')).json();
  const key = base32Decode(begun.secret);
  const code = steps => hotp(key, stepAt(Date.now()) + steps);
  const done = await app.post('/v1/me/factors/authenticator/confirm', {code: code(0)});
  assert.equal(done.status, 200);
  return {code, recovery: (await done.json()).recovery, begun};
}
/** Signs in again on a new browser (its own cookie jar) with the password and a recovery code. */
async function otherBrowser(app, recovery) {
  const own = app.jar;
  app.jar = new Map();
  assert.equal((await app.post('/auth/password', {email: 'owner@example.test', password: strong})).status, 200);
  assert.equal((await app.post('/auth/second', {recovery})).status, 200);
  const jar = app.jar;
  app.jar = own;
  return jar;
}
const as = async (app, jar, work) => {
  const own = app.jar;
  app.jar = jar;
  try {
    return await work();
  } finally {
    app.jar = own;
  }
};

test('setup over HTTP stores the secret sealed, turns on the factor and shows recovery codes once', async () => {
  const app = await bootServer(store, {factors});
  const {begun, recovery, code} = await enrolled(app);
  assert.match(begun.uri, /^otpauth:\/\/totp\/EnvSync:owner%40example\.test\?secret=/);
  assert.equal(recovery.length, 8);
  const {rows: [row]} = await db.admin.query('SELECT secret, pending FROM envsync_totp');
  assert.ok(row.secret && !row.pending);
  assert.ok(!JSON.stringify(row).includes(begun.secret), 'the stored secret is sealed, never plain');
  const status = await (await app.get('/v1/me/factors')).json();
  assert.deepEqual(status, {available: true, authenticator: {enabled: true, waiting: false}, recovery: {left: 8, low: false}});
  assert.equal((await app.post('/v1/me/factors/authenticator')).status, 403, 'a person with a factor must pass Verify before adding another');
  assert.equal((await app.post('/v1/me/verify', {code: code(1)})).status, 200);
  assert.equal((await app.post('/v1/me/factors/authenticator')).status, 409);
  assert.ok(!JSON.stringify(status).includes(begun.secret));
});

test('a wrong first code does not turn the factor on, and a second setup replaces the first', async () => {
  const app = await bootServer(store, {factors});
  await app.post('/auth/register', {email: 'owner@example.test', name: 'Ola Owner', password: strong});
  const first = await (await app.post('/v1/me/factors/authenticator')).json();
  assert.equal((await app.post('/v1/me/factors/authenticator/confirm', {code: '000000'})).status, 400);
  const second = await (await app.post('/v1/me/factors/authenticator')).json();
  assert.notEqual(first.secret, second.secret);
  assert.equal((await app.post('/v1/me/factors/authenticator/confirm', {code: hotp(base32Decode(first.secret), stepAt(Date.now()))})).status, 400, 'the replaced secret no longer works');
  assert.equal((await app.post('/v1/me/factors/authenticator/confirm', {code: hotp(base32Decode(second.secret), stepAt(Date.now()))})).status, 200);
});

test('a key that reads values needs Verify from a person with a factor; one that does not read values does not', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  const refused = await app.post('/v1/me/keys', readKey);
  assert.deepEqual([refused.status, (await refused.json()).code], [403, 'verify_required']);
  assert.equal((await app.post('/v1/me/keys', {name: 'Reports', permissions: ['reports:write']})).status, 201);
  assert.equal((await app.post('/v1/me/verify', {code: '000000'})).status, 401);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 200);
  assert.equal((await app.post('/v1/me/keys', readKey)).status, 201);
});

test('verifying one session leaves the person\'s other sessions locked', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  const other = await otherBrowser(app, person.recovery[0]);
  // A second-step sign-in is itself a check, so both start verified; let both lapse.
  await db.admin.query('UPDATE envsync_sessions SET verified_until = NULL');
  assert.equal((await app.post('/v1/me/keys', readKey)).status, 403);
  assert.equal((await as(app, other, () => app.post('/v1/me/keys', readKey))).status, 403);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 200);
  assert.equal((await app.post('/v1/me/keys', readKey)).status, 201, 'the verified session can');
  const locked = await as(app, other, () => app.post('/v1/me/keys', readKey));
  assert.deepEqual([locked.status, (await locked.json()).code], [403, 'verify_required']);
});

test('lock now ends Verify on this session at once and leaves the other sessions as they were', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  const other = await otherBrowser(app, person.recovery[0]);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 200);
  assert.equal((await app.send('DELETE', '/v1/me/verify')).status, 200);
  const locked = await app.post('/v1/me/keys', readKey);
  assert.deepEqual([locked.status, (await locked.json()).code], [403, 'verify_required']);
  assert.equal((await as(app, other, () => app.post('/v1/me/keys', readKey))).status, 201, 'the other session stays verified');
  assert.equal((await app.send('DELETE', '/v1/me/verify')).status, 200, 'locking twice is not an error');
  assert.equal((await app.send('DELETE', '/v1/me/verify', undefined, {origin: 'https://evil.example.test'})).status, 403);
  app.jar.clear();
  assert.equal((await app.send('DELETE', '/v1/me/verify')).status, 401);
});

test('signing in with the second step counts as a check on that session, for ten minutes', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  const other = await otherBrowser(app, person.recovery[0]);
  assert.equal((await as(app, other, () => app.post('/v1/me/keys', readKey))).status, 201);
  const {rows} = await db.admin.query('SELECT verified_until > now() + interval \'9 minutes\' AS fresh, verified_until < now() + interval \'11 minutes\' AS bounded FROM envsync_sessions WHERE verified_until IS NOT NULL');
  assert.deepEqual(rows, [{fresh: true, bounded: true}]);
});

test('removing the authenticator needs Verify, ends the factor, and the recovery codes go with it', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  assert.equal((await app.send('DELETE', '/v1/me/factors/authenticator')).status, 403);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 200);
  assert.equal((await app.send('DELETE', '/v1/me/factors/authenticator')).status, 200);
  assert.deepEqual(await (await app.get('/v1/me/factors')).json(), {available: true, authenticator: {enabled: false, waiting: false}, recovery: {left: 0, low: false}});
  assert.equal((await app.post('/v1/me/factors/recovery')).status, 409, 'no codes without a factor');
  const refused = await app.post('/v1/me/keys', readKey);
  assert.deepEqual([refused.status, (await refused.json()).code], [403, 'factor_required'], 'without a factor no key may read values');
});

test('five wrong Verify codes lock that session even against the right code', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  for (let n = 0; n < 4; n++) assert.equal((await app.post('/v1/me/verify', {code: '000000'})).status, 401);
  assert.equal((await app.post('/v1/me/verify', {code: '000000'})).status, 429);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 429);
});

test('without a key file the factor routes say setup is off', async () => {
  const app = await bootServer(store, {factors: postgresFactors(store, null)});
  await app.post('/auth/register', {email: 'owner@example.test', name: 'Ola Owner', password: strong});
  assert.deepEqual(await (await app.get('/v1/me/factors')).json(), {available: false, authenticator: {enabled: false, waiting: false}, recovery: {left: 0, low: false}});
  const refused = await app.post('/v1/me/factors/authenticator');
  assert.deepEqual([refused.status, (await refused.json()).code], [503, 'unavailable']);
});

test('parallel wrong Verify codes on one session are counted before they are checked', async () => {
  const seen = {checks: 0};
  const spied = {...factors, totp: {...factors.totp, verify: (...args) => { seen.checks += 1; return factors.totp.verify(...args); }}};
  const app = await bootServer(store, {factors: spied});
  const person = await enrolled(app);
  const results = await Promise.all(Array.from({length: 50}, (_, n) => app.post('/v1/me/verify', {code: String(100000 + n)})));
  assert.ok(results.every(result => result.status === 401 || result.status === 429));
  assert.ok(seen.checks <= 5, seen.checks + ' codes were checked');
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 429);
});

test('adding and removing a factor and renewing recovery codes are in the person\'s security record, never with a secret or a code', async () => {
  const app = await bootServer(store, {factors});
  const person = await enrolled(app);
  assert.equal((await app.post('/v1/me/verify', {code: person.code(1)})).status, 200);
  const renewed = await app.post('/v1/me/factors/recovery');
  assert.equal(renewed.status, 200);
  const codes = (await renewed.json()).recovery;
  assert.equal((await app.send('DELETE', '/v1/me/factors/authenticator')).status, 200);
  const record = await (await app.get('/v1/me/security')).json();
  const text = JSON.stringify(record);
  assert.deepEqual(record.items.map(item => [item.action, item.subject.id]).reverse(), [
    ['factor.added', 'authenticator'], ['recovery.renewed', 'recovery'], ['recovery.renewed', 'recovery'], ['factor.removed', 'authenticator']]);
  assert.ok(record.items.every(item => item.actor.label === 'Ola Owner'));
  for (const secret of [person.begun.secret, ...person.recovery, ...codes]) assert.equal(text.includes(secret), false);
});

test('removing a setup that was never confirmed leaves no record', async () => {
  const app = await bootServer(store, {factors});
  await app.post('/auth/register', {email: 'owner@example.test', name: 'Ola Owner', password: strong});
  await app.post('/v1/me/factors/authenticator');
  assert.equal((await app.send('DELETE', '/v1/me/factors/authenticator')).status, 200);
  assert.deepEqual((await (await app.get('/v1/me/security')).json()).items, []);
});
