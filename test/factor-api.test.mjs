import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createFactorApi} from '../src/server/factor-api.mjs';
import {FactorRequired, FactorsUnavailable} from '../src/server/factors.mjs';
import {metricRoute} from '../src/server/metrics.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);
const secret = Buffer.from('12345678901234567890');

/** A server over a fake factors store; `calls` records what reached it. */
function serve(overrides = {}, age = 0) {
  const calls = [];
  const note = (name, value) => async (...args) => { calls.push([name, ...args]); return typeof value === 'function' ? value(...args) : value; };
  const factors = {
    available: true,
    hasFactor: async () => false,
    totp: {status: note('status', {enabled: false, waiting: false}), begin: note('begin', secret), confirm: note('confirm', 'done'), remove: note('remove', true)},
    recovery: {remaining: note('remaining', {left: 0, low: false}), regenerate: note('regenerate', ['aaaa-1111', 'bbbb-2222'])},
    ...overrides,
  };
  const people = {account: async () => ({email: 'owner@example.test'})};
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date(Date.now() - age)} : null};
  const organizations = createFactorApi({factors, people, sessions, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  const change = (method, url, body) => send(method, url, {body, headers: {cookie, origin, ...(body === undefined ? {} : {'content-type': 'application/json'})}});
  return {calls, send, change, read: url => send('GET', url, {headers: {cookie}})};
}

test('factor routes need a signed-in person, and changes the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/me/factors')).status, 401);
  assert.equal((await send('POST', '/v1/me/factors/authenticator', {headers: {cookie}})).status, 403);
  assert.equal((await send('DELETE', '/v1/me/factors/authenticator', {headers: {cookie}})).status, 403);
  assert.deepEqual(calls, []);
});

test('the status says what the person has and whether setup is possible', async () => {
  const {read} = serve({recovery: {remaining: async () => ({left: 8, low: false}), regenerate: async () => null}});
  assert.deepEqual((await read('/v1/me/factors')).body, {available: true, authenticator: {enabled: false, waiting: false}, recovery: {left: 8, low: false}});
});

test('setup answers with the key as text and an otpauth address, and nothing but the answer holds them', async () => {
  const {change, calls} = serve();
  const made = await change('POST', '/v1/me/factors/authenticator');
  assert.equal(made.status, 200);
  assert.match(made.body.secret, /^[A-Z2-7]{32}$/);
  assert.match(made.body.uri, /^otpauth:\/\/totp\/EnvSync:owner%40example\.test\?secret=/);
  assert.ok(made.body.uri.includes('secret=' + made.body.secret));
  assert.deepEqual(calls[0], ['begin', 'u1']);
});

test('setup is refused without a key file and when an authenticator already exists', async () => {
  assert.equal((await serve({available: false}).change('POST', '/v1/me/factors/authenticator')).body.code, 'unavailable');
  const noKey = serve({totp: {begin: async () => { throw new FactorsUnavailable(); }}});
  assert.equal((await noKey.change('POST', '/v1/me/factors/authenticator')).status, 503);
  assert.equal((await serve({totp: {begin: async () => null}}).change('POST', '/v1/me/factors/authenticator')).body.code, 'factor_exists');
});

test('confirming checks the code and returns the recovery codes once', async () => {
  const {change, calls} = serve();
  const done = await change('POST', '/v1/me/factors/authenticator/confirm', {code: '123456'});
  assert.deepEqual(done.body, {ok: true, recovery: ['aaaa-1111', 'bbbb-2222']});
  assert.deepEqual(calls.map(call => call[0]), ['confirm', 'regenerate']);
  assert.equal((await change('POST', '/v1/me/factors/authenticator/confirm', {})).body.code, 'code');
  assert.equal((await serve({totp: {confirm: async () => 'wrong'}}).change('POST', '/v1/me/factors/authenticator/confirm', {code: '000000'})).body.code, 'code');
  assert.equal((await serve({totp: {confirm: async () => 'none'}}).change('POST', '/v1/me/factors/authenticator/confirm', {code: '000000'})).body.code, 'no_setup');
});

test('a wrong code does not renew the recovery codes', async () => {
  let renewed = 0;
  const {change} = serve({totp: {confirm: async () => 'wrong'}, recovery: {remaining: async () => ({}), regenerate: async () => { renewed += 1; return []; }}});
  await change('POST', '/v1/me/factors/authenticator/confirm', {code: '000000'});
  assert.equal(renewed, 0);
});

test('removal and renewal need a recent sign-in, and renewal needs a factor', async () => {
  const stale = serve({}, 11 * 60000);
  assert.equal((await stale.change('DELETE', '/v1/me/factors/authenticator')).body.code, 'recent_signin');
  assert.equal((await stale.change('POST', '/v1/me/factors/recovery')).body.code, 'recent_signin');
  assert.equal((await stale.read('/v1/me/factors')).status, 200);
  const fresh = serve();
  assert.equal((await fresh.change('DELETE', '/v1/me/factors/authenticator')).status, 200);
  assert.equal((await fresh.change('POST', '/v1/me/factors/recovery')).body.recovery.length, 2);
  assert.equal((await serve({totp: {remove: async () => false}}).change('DELETE', '/v1/me/factors/authenticator')).status, 404);
  assert.equal((await serve({recovery: {regenerate: async () => null}}).change('POST', '/v1/me/factors/recovery')).body.code, 'no_factor');
});

test('the metrics name the factor routes in one group and never a secret', () => {
  for (const path of ['/v1/me/factors', '/v1/me/factors/authenticator', '/v1/me/factors/authenticator/confirm', '/v1/me/factors/recovery', '/v1/me/verify']) assert.equal(metricRoute(path), 'factors');
});

/** The Verify route over fakes: `good` says which codes pass, `verified` records the sessions that were verified. */
function serveVerify({factor = true, good = code => code === '123456', limits = undefined, passkeys = undefined} = {}) {
  const verified = [];
  const factors = {
    available: true, hasFactor: async () => factor,
    totp: {verify: async (_user, code) => good(code)},
    recovery: {spend: async (_user, code) => code === 'aaaa-1111', remaining: async () => ({left: 7, low: false})},
    passkeys,
  };
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', digest: 'd1', authenticatedAt: new Date()} : null, verify: async digest => { verified.push(digest); return true; }};
  const server = application({projects: new Map(), store: {}, organizations: createFactorApi({factors, people: {account: async () => ({})}, sessions, origin, limits})});
  const post = (body, url = '/v1/me/verify') => new Promise(resolve => {
    const headers = {cookie, origin, ...(body === undefined ? {} : {'content-type': 'application/json'})};
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method: 'POST', url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  return {post, verified};
}

/** An in-memory limit store with the same calls as the real one. */
function memoryLimits() {
  const failures = new Map();
  return {
    check: async key => (failures.get(key) ?? 0) >= 5 ? 900 : 0,
    fail: async (key, rule) => { failures.set(key, (failures.get(key) ?? 0) + 1); return failures.get(key) >= rule.max ? rule.block : 0; },
    clear: async key => { failures.delete(key); },
    forgive: async key => { if (failures.get(key)) failures.set(key, failures.get(key) - 1); },
  };
}

test('Verify with a good code marks only the calling session, and answers without secrets', async () => {
  const {post, verified} = serveVerify();
  const done = await post({code: '123456'});
  assert.deepEqual([done.status, done.body], [200, {ok: true}]);
  assert.deepEqual(verified, ['d1']);
});

test('Verify with a recovery code spends it and says how many are left', async () => {
  const {post, verified} = serveVerify();
  assert.deepEqual((await post({recovery: 'aaaa-1111'})).body, {ok: true, recovery: {left: 7, low: false}});
  assert.deepEqual(verified, ['d1']);
});

test('Verify with a wrong code, both kinds of code or none, or a person with no factor, verifies nothing', async () => {
  const {post, verified} = serveVerify();
  assert.equal((await post({code: '000000'})).body.code, 'code');
  assert.equal((await post({recovery: 'wrong'})).status, 401);
  assert.equal((await post({code: '123456', recovery: 'aaaa-1111'})).body.code, 'code');
  assert.equal((await post({})).status, 400);
  assert.equal((await serveVerify({factor: false}).post({code: '123456'})).body.code, 'no_factor');
  assert.deepEqual(verified, []);
});

test('five wrong Verify codes lock that session, even against the right one, and say how long', async () => {
  const {post, verified} = serveVerify({limits: memoryLimits()});
  for (let tries = 0; tries < 4; tries += 1) assert.equal((await post({code: '000000'})).status, 401);
  assert.equal((await post({code: '000000'})).status, 429);
  const locked = await post({code: '123456'});
  assert.equal(locked.status, 429);
  assert.deepEqual(verified, []);
});

test('a missing key file is an answer, not a crash, for Verify', async () => {
  const {post} = serveVerify({good: () => { throw new FactorsUnavailable(); }});
  assert.equal((await post({code: '123456'})).body.code, 'unavailable');
});

/** A fake passkeys store that records what reached it. */
function fakePasskeys(overrides = {}) {
  return {
    limit: 10,
    list: async () => [{id: 'abc_-1', name: 'Office key', createdAt: '2026-01-01T00:00:00Z', lastUsedAt: null, deviceType: 'multiDevice', backedUp: true}],
    beginRegistration: async () => ({challenge: 'ch', rp: {name: 'EnvSync'}}),
    finishRegistration: async () => ({result: 'added', first: true}),
    remove: async () => true,
    ...overrides,
  };
}

test('the status lists passkeys with their names and never their keys', async () => {
  const {read} = serve({passkeys: fakePasskeys()});
  const {body} = await read('/v1/me/factors');
  assert.equal(body.passkeyLimit, 10);
  assert.deepEqual(body.passkeys.map(item => item.name), ['Office key']);
  assert.equal(JSON.stringify(body).includes('public'), false);
  assert.equal((await serve().read('/v1/me/factors')).body.passkeys, undefined, 'a server without passkeys says nothing about them');
});

test('registering a passkey asks for options, then keeps what the browser made and returns recovery codes for the first factor', async () => {
  const {change, calls} = serve({passkeys: fakePasskeys()});
  const options = await change('POST', '/v1/me/factors/passkeys/options');
  assert.equal(options.body.challenge, 'ch');
  const added = await change('POST', '/v1/me/factors/passkeys', {credential: {id: 'abc'}, name: 'Laptop'});
  assert.deepEqual(added.body, {ok: true, recovery: ['aaaa-1111', 'bbbb-2222']});
  assert.deepEqual(calls.map(call => call[0]), ['regenerate']);
  const later = serve({passkeys: fakePasskeys({finishRegistration: async () => ({result: 'added', first: false})})});
  assert.deepEqual((await later.change('POST', '/v1/me/factors/passkeys', {credential: {id: 'abc'}})).body, {ok: true});
  assert.equal(later.calls.length, 0, 'a second factor leaves the recovery codes as they are');
});

test('a passkey that does not check, is already kept or is one too many is refused with its own code', async () => {
  const refused = async result => (await serve({passkeys: fakePasskeys({finishRegistration: async () => ({result})})}).change('POST', '/v1/me/factors/passkeys', {credential: {id: 'x'}})).body.code;
  assert.equal(await refused('wrong'), 'passkey');
  assert.equal(await refused('exists'), 'passkey_exists');
  assert.equal(await refused('limit'), 'passkey_limit');
  assert.equal((await serve({passkeys: fakePasskeys()}).change('POST', '/v1/me/factors/passkeys', {name: 'x'})).body.code, 'credential');
  assert.equal((await serve({passkeys: fakePasskeys({beginRegistration: async () => null})}).change('POST', '/v1/me/factors/passkeys/options')).body.code, 'passkey_limit');
  assert.equal((await serve().change('POST', '/v1/me/factors/passkeys/options')).status, 503);
});

test('removing a passkey is for its owner, and the answer for one that is not theirs is not found', async () => {
  const {change} = serve({passkeys: fakePasskeys()});
  assert.equal((await change('DELETE', '/v1/me/factors/passkeys/abc_-1')).status, 200);
  assert.equal((await serve({passkeys: fakePasskeys({remove: async () => false})}).change('DELETE', '/v1/me/factors/passkeys/abc_-1')).status, 404);
});

test('passkey routes are protected actions: a person with a factor needs Verify, and a person without one a recent sign-in', async () => {
  const stale = serve({passkeys: fakePasskeys()}, 3600000);
  assert.equal((await stale.change('POST', '/v1/me/factors/passkeys/options')).body.code, 'recent_signin');
  const protectedPerson = serve({hasFactor: async () => true, passkeys: fakePasskeys()});
  assert.equal((await protectedPerson.change('POST', '/v1/me/factors/passkeys/options')).body.code, 'verify_required');
  assert.equal((await protectedPerson.change('DELETE', '/v1/me/factors/passkeys/abc')).body.code, 'verify_required');
});

test('passkey routes count as factor traffic in the metrics and not by passkey id', () => {
  for (const path of ['/v1/me/factors/passkeys', '/v1/me/factors/passkeys/options', '/v1/me/factors/passkeys/abc_-1']) assert.equal(metricRoute(path), 'factors');
});

/** A passkey store whose challenge is kept per key, so the test can see which session it was made for. */
function verifyPasskeys() {
  const kept = new Map();
  return {kept, limit: 10,
    beginAssertion: async (_user, key) => { kept.set(key, true); return {challenge: 'ch'}; },
    assert: async (_user, key, response) => kept.delete(key) && response.id === 'good'};
}

test('Verify with a passkey uses the challenge made for this session and verifies only it', async () => {
  const passkeys = verifyPasskeys();
  const {post, verified} = serveVerify({passkeys});
  assert.deepEqual((await post(undefined, '/v1/me/verify/passkey')).body, {challenge: 'ch'});
  assert.deepEqual([...passkeys.kept.keys()], ['verify:d1']);
  assert.deepEqual((await post({passkey: {id: 'good'}})).body, {ok: true});
  assert.deepEqual(verified, ['d1']);
  assert.equal((await post({passkey: {id: 'good'}})).status, 401, 'the challenge was spent');
});

test('Verify with a wrong passkey, a passkey with a code, or no passkey to use, verifies nothing', async () => {
  const passkeys = verifyPasskeys();
  const {post, verified} = serveVerify({passkeys});
  await post(undefined, '/v1/me/verify/passkey');
  assert.equal((await post({passkey: {id: 'bad'}})).body.code, 'code');
  assert.equal((await post({passkey: {id: 'good'}, code: '123456'})).body.code, 'code');
  assert.equal((await post({passkey: 'good'})).status, 400);
  assert.equal((await serveVerify({passkeys: {...passkeys, beginAssertion: async () => null}}).post(undefined, '/v1/me/verify/passkey')).body.code, 'no_passkey');
  assert.equal((await serveVerify().post(undefined, '/v1/me/verify/passkey')).status, 503);
  assert.deepEqual(verified, []);
});

test('asking for a passkey challenge is stopped while the session is locked for wrong answers', async () => {
  const passkeys = verifyPasskeys();
  const {post} = serveVerify({passkeys, limits: memoryLimits()});
  for (let n = 0; n < 5; n++) await post({code: '000000'});
  assert.equal((await post(undefined, '/v1/me/verify/passkey')).status, 429);
  assert.equal(passkeys.kept.size, 0);
});

test('removing the last factor is refused while an organization requires one, naming it, for the authenticator and a passkey alike', async () => {
  const required = async () => { throw new FactorRequired(['Acme', 'Bolt']); };
  const {change} = serve({totp: {remove: required}, passkeys: fakePasskeys({remove: required})});
  for (const url of ['/v1/me/factors/authenticator', '/v1/me/factors/passkeys/abc']) {
    const refused = await change('DELETE', url);
    assert.deepEqual([refused.status, refused.body.code], [409, 'factor_required'], url);
    assert.match(refused.body.title, /Acme, Bolt.*requires a second factor/);
  }
});

test('authenticator setup and confirmation are protected actions, and a second factor leaves the saved recovery codes alone', async () => {
  const protectedPerson = serve({hasFactor: async () => true});
  assert.equal((await protectedPerson.change('POST', '/v1/me/factors/authenticator')).body.code, 'verify_required');
  assert.equal((await protectedPerson.change('POST', '/v1/me/factors/authenticator/confirm', {code: '123456'})).body.code, 'verify_required');
  assert.deepEqual(protectedPerson.calls, []);
  const first = serve();
  assert.equal((await first.change('POST', '/v1/me/factors/authenticator')).status, 200, 'first-time setup needs only a recent sign-in');
  assert.deepEqual((await first.change('POST', '/v1/me/factors/authenticator/confirm', {code: '123456'})).body.recovery, ['aaaa-1111', 'bbbb-2222']);
});

test('lock now asks the sessions store to lock this session by its digest, and answers a missing session with 401', async () => {
  const locked = [];
  const make = alive => {
    const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', digest: 'd1', authenticatedAt: new Date()} : null, lock: async digest => { locked.push(digest); return alive; }};
    const server = application({projects: new Map(), store: {}, organizations: createFactorApi({factors: {available: true, hasFactor: async () => true}, people: {account: async () => ({})}, sessions, origin})});
    return () => new Promise(resolve => {
      const request = Object.assign(Readable.from([]), {method: 'DELETE', url: '/v1/me/verify', headers: {cookie, origin}});
      server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
    });
  };
  assert.deepEqual(await make(true)(), {status: 200, body: {ok: true}});
  assert.equal((await make(false)()).status, 401);
  assert.deepEqual(locked, ['d1', 'd1']);
});
