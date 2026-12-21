import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createFactorApi} from '../src/server/factor-api.mjs';
import {createKeyApi} from '../src/server/key-api.mjs';
import {createOrganizationApi} from '../src/server/organization-api.mjs';
import {createProjectApi} from '../src/server/project-api.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const tokens = {fresh: 'f'.repeat(30), verified: 'v'.repeat(30), old: 'o'.repeat(30), oldVerified: 'p'.repeat(30)};
const minute = 60000;
/** Four sessions of one person: just signed in, signed in and verified, signed in long ago, and long ago but verified just now. */
const sessions = {find: async token => ({
  [tokens.fresh]: {userId: 'u1', authenticatedAt: new Date(), verifiedUntil: null},
  [tokens.verified]: {userId: 'u1', authenticatedAt: new Date(), verifiedUntil: new Date(Date.now() + 5 * minute)},
  [tokens.old]: {userId: 'u1', authenticatedAt: new Date(Date.now() - 3600000), verifiedUntil: null},
  [tokens.oldVerified]: {userId: 'u1', authenticatedAt: new Date(Date.now() - 3600000), verifiedUntil: new Date(Date.now() + 5 * minute)},
})[token] ?? null};

/** One person's data behind every protected route, recording what reached it. */
function serve({factor}) {
  const calls = [];
  const note = (name, value) => async (...args) => { calls.push(name); return typeof value === 'function' ? value(...args) : value; };
  const factors = {
    available: true, hasFactor: async () => factor,
    totp: {status: note('status', {}), begin: note('begin', Buffer.alloc(20)), confirm: note('confirm', 'done'), remove: note('removeFactor', true)},
    recovery: {remaining: note('remaining', {}), regenerate: note('regenerate', ['a'])},
  };
  const shared = {sessions, origin, factors};
  const apis = [
    createFactorApi({factors, people: {account: async () => ({})}, ...shared}),
    createKeyApi({data: /** @type {any} */ ({createPersonal: note('createPersonal', {decision: 'allow', item: {}, key: 'k'}), createService: note('createService', {decision: 'allow', item: {}, key: 'k'})}), ...shared}),
    createOrganizationApi({data: /** @type {any} */ ({remove: note('removeOrganization', {decision: 'allow'}), transfer: note('transfer', {decision: 'allow'}), get: note('get', {})}), members: /** @type {any} */ ({resetFactors: note('resetFactors', {decision: 'allow'})}), ...shared}),
    createProjectApi({data: /** @type {any} */ ({remove: note('removeProject', {decision: 'allow'})}), access: /** @type {any} */ ({}), ...shared}),
  ];
  const organizations = {async route(call) { for (const api of apis) if (await api.route(call)) return true; return false; }};
  const server = application({projects: new Map(), store: {}, organizations});
  const change = (method, url, who, body) => new Promise(resolve => {
    const headers = {cookie: sessionCookieName + '=' + tokens[who], origin, ...(body === undefined ? {} : {'content-type': 'application/json'})};
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  return {calls, change};
}

const readKey = {name: 'CI', permissions: ['values:read']};
const reportKey = {name: 'CI', permissions: ['reports:write']};
/** Every protected action: how to call it, and the data call that shows it ran. */
const actions = [
  ['removing the authenticator', 'DELETE', '/v1/me/factors/authenticator', undefined, 'removeFactor'],
  ['renewing recovery codes', 'POST', '/v1/me/factors/recovery', undefined, 'regenerate'],
  ['making a key that reads values', 'POST', '/v1/me/keys', readKey, 'createPersonal'],
  ['making a service key that reads values', 'POST', '/v1/projects/p1/keys', readKey, 'createService'],
  ['deleting an organization', 'DELETE', '/v1/organizations/acme', undefined, 'removeOrganization'],
  ['transferring ownership', 'POST', '/v1/organizations/acme/transfer', {userId: 'u2'}, 'transfer'],
  ['deleting a project', 'DELETE', '/v1/projects/p1', undefined, 'removeProject'],
  ['resetting a member\'s second factors', 'POST', '/v1/organizations/acme/members/u2/reset-factors', undefined, 'resetFactors'],
];

for (const [name, method, url, body, ran] of actions) {
  test(name + ' asks a person with a factor for a fresh second factor on that session, and a recent sign-in is not enough', async () => {
    const {change, calls} = serve({factor: true});
    const refused = await change(method, url, 'fresh', body);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'verify_required');
    assert.equal((await change(method, url, 'old', body)).body.code, 'verify_required');
    assert.ok(!calls.includes(ran), 'nothing ran');
    assert.equal((await change(method, url, 'verified', body)).status < 300, true);
    assert.ok(calls.includes(ran));
  });

  test(name + ' by a person with a factor works after Verify even when the sign-in is old', async () => {
    const {change, calls} = serve({factor: true});
    assert.equal((await change(method, url, 'oldVerified', body)).status < 300, true);
    assert.ok(calls.includes(ran));
  });
}

test('a person without a factor is asked only for what they were before: a recent sign-in where there was one', async () => {
  for (const [name, method, url, body, ran] of actions) {
    if (name === 'removing the authenticator' || name === 'renewing recovery codes') continue;
    const {change, calls} = serve({factor: false});
    if (name.includes('key that reads values')) {
      // A key that reads values is held to the same second factor as reading them: without one it is refused.
      const refused = await change(method, url, 'fresh', body);
      assert.equal(refused.status, 403, name);
      assert.equal(refused.body.code, 'factor_required', name);
      assert.ok(!calls.includes(ran), name + ' did not run');
      continue;
    }
    const needsRecent = !name.includes('project');
    assert.equal((await change(method, url, 'fresh', body)).status < 300, true, name + ' with a fresh sign-in');
    assert.ok(calls.includes(ran), name);
    const stale = await change(method, url, 'old', body);
    if (needsRecent) assert.equal(stale.body.code, 'recent_signin', name);
    else assert.equal(stale.status < 300, true, name + ' was never held to a recent sign-in');
  }
});

test('a key that cannot read values is not a protected action', async () => {
  const {change, calls} = serve({factor: true});
  assert.equal((await change('POST', '/v1/me/keys', 'fresh', reportKey)).status, 201);
  assert.equal((await change('POST', '/v1/projects/p1/keys', 'fresh', reportKey)).status, 201);
  assert.deepEqual(calls, ['createPersonal', 'createService']);
});

test('verifying one session leaves the person\'s other sessions locked', async () => {
  const {change} = serve({factor: true});
  assert.equal((await change('DELETE', '/v1/organizations/acme', 'verified')).status, 200);
  assert.equal((await change('DELETE', '/v1/organizations/acme', 'fresh')).body.code, 'verify_required');
  assert.equal((await change('DELETE', '/v1/organizations/acme', 'old')).body.code, 'verify_required');
});
