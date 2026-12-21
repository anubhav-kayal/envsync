import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {combineRoutes} from '../src/server/api-routes.mjs';
import {createInvitationApi} from '../src/server/invitation-api.mjs';
import {createKeyApi} from '../src/server/key-api.mjs';
import {memoryLimits, rules} from '../src/server/limits.mjs';
import {createOrganizationApi} from '../src/server/organization-api.mjs';
import {createProjectApi} from '../src/server/project-api.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';
import {createWorkspaceApi} from '../src/server/workspace-api.mjs';

const origin = 'https://envsync.example.invalid';
const sessionOf = token => ({userId: 'u-' + token, authenticatedAt: new Date()});
const sessions = {find: async token => token?.startsWith('c') ? sessionOf(token) : null};
const made = {decision: 'allow', item: {id: 'x', code: 'join-AAAA-BBBB-CCCC-DDDD'}, key: 'esk1_' + 'A'.repeat(43)};
const answering = new Proxy({}, {get: () => async () => made});

function serve(limits = memoryLimits()) {
  const shared = {sessions, origin, limits};
  const organizations = combineRoutes(
    createOrganizationApi({data: /** @type {any} */ (answering), members: /** @type {any} */ (answering), ...shared}),
    createWorkspaceApi({data: /** @type {any} */ (answering), ...shared}),
    createProjectApi({data: /** @type {any} */ (answering), access: /** @type {any} */ (answering), ...shared}),
    createInvitationApi({data: /** @type {any} */ (answering), ...shared}),
    createKeyApi({data: /** @type {any} */ (answering), ...shared}),
  );
  const server = application({projects: new Map(), store: {}, organizations});
  return (method, url, body, person = 'c1') => new Promise(resolve => {
    const headers = {cookie: sessionCookieName + '=' + person.padEnd(30, 'x'), origin, 'content-type': 'application/json'};
    const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {method, url, headers});
    server.emit('request', request, {writeHead(status, head) { this.status = status; this.head = head; }, end(text) { resolve({status: this.status, head: this.head, body: text ? JSON.parse(text) : null}); }});
  });
}
const creations = [
  ['createOrganization', 'POST', '/v1/organizations', {name: 'Acme'}],
  ['createWorkspace', 'POST', '/v1/organizations/o1/workspaces', {name: 'Payments'}],
  ['createProject', 'POST', '/v1/workspaces/w1/projects', {name: 'Billing'}],
  ['createInvitation', 'POST', '/v1/organizations/o1/invitations', {}],
  ['createKey', 'POST', '/v1/me/keys', {name: 'CI', permissions: ['reports:read']}],
  ['createKey', 'POST', '/v1/projects/p1/keys', {name: 'CI', permissions: ['reports:read']}],
];

test('every creation route is refused with 429 and Retry-After once its rule is spent, for that person only', async () => {
  for (const [rule, method, url, body] of creations) {
    const send = serve();
    // The key routes share one rule, so a fresh server proves each route reaches it by itself.
    for (let n = 0; n < rules[rule].max; n++) assert.equal((await send(method, url, body)).status < 400, true, url + ' #' + n);
    const refused = await send(method, url, body);
    assert.equal(refused.status, 429, url);
    assert.equal(refused.body.code, 'rate_limited');
    assert.ok(Number(refused.head['retry-after']) > 0);
    assert.notEqual((await send(method, url, body, 'c2')).status, 429, 'another person is not blocked: ' + url);
  }
});

test('reading is never counted, and a request that only lists spends nothing', async () => {
  const send = serve();
  for (let n = 0; n < 50; n++) assert.equal((await send('GET', '/v1/me/keys')).status < 400, true);
  assert.equal((await send('POST', '/v1/me/keys', {name: 'CI', permissions: ['reports:read']})).status, 201);
});

test('a limit store that fails does not stop people working', async () => {
  const broken = {check: async () => { throw new Error('down'); }, fail: async () => { throw new Error('down'); }};
  assert.equal((await serve(/** @type {any} */ (broken))('POST', '/v1/me/keys', {name: 'CI', permissions: ['reports:read']})).status, 201);
});

test('a member reset is counted as it arrives, so parallel requests cannot all pass the limit', async () => {
  const inner = memoryLimits();
  // A store whose answers take a moment: requests that check first and count afterwards would all see an open bucket.
  const slow = {
    check: async key => { await new Promise(resolve => setTimeout(resolve, 5)); return inner.check(key); },
    fail: async (key, rule) => { await new Promise(resolve => setTimeout(resolve, 5)); return inner.fail(key, rule); },
  };
  const send = serve(/** @type {any} */ (slow));
  const answers = await Promise.all(Array.from({length: 12}, () => send('POST', '/v1/organizations/o1/members/u2/reset-factors')));
  assert.equal(answers.filter(answer => answer.status < 400).length, 3, 'three resets an hour are served');
  assert.equal(answers.filter(answer => answer.status === 429).length, 9);
  const refused = answers.find(answer => answer.status === 429);
  assert.ok(Number(refused?.head['retry-after']) > 0);
  assert.notEqual((await send('POST', '/v1/organizations/o1/members/u2/reset-factors', undefined, 'c2')).status, 429, 'another person is not blocked');
});
