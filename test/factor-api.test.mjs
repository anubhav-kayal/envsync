import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createFactorApi} from '../src/server/factor-api.mjs';
import {FactorsUnavailable} from '../src/server/factors.mjs';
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
function serveVerify({factor = true, good = code => code === '123456', limits = undefined} = {}) {
  const verified = [];
  const factors = {
    available: true, hasFactor: async () => factor,
    totp: {verify: async (_user, code) => good(code)},
    recovery: {spend: async (_user, code) => code === 'aaaa-1111', remaining: async () => ({left: 7, low: false})},
  };
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', digest: 'd1', authenticatedAt: new Date()} : null, verify: async digest => { verified.push(digest); return true; }};
  const server = application({projects: new Map(), store: {}, organizations: createFactorApi({factors, people: {account: async () => ({})}, sessions, origin, limits})});
  const post = body => new Promise(resolve => {
    const headers = {cookie, origin, 'content-type': 'application/json'};
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {method: 'POST', url: '/v1/me/verify', headers});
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
