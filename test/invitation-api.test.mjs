import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createInvitationApi, readInvitation} from '../src/server/invitation-api.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

/** A server over fake invitation data; `calls` records what reached it. */
function serve(data = {}) {
  const calls = [];
  const fake = Object.fromEntries(['list', 'create', 'revoke'].map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return data[name]?.(...args);
  }]));
  const organizations = createInvitationApi({data: /** @type {any} */ (fake), sessions: {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null}, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  const change = (method, url, body) => send(method, url, {body, headers: {cookie, origin, 'content-type': 'application/json'}});
  return {calls, send, change, read: url => send('GET', url, {headers: {cookie}})};
}

test('invitation routes need a signed-in person, and changes the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/organizations/o1/invitations')).status, 401);
  assert.equal((await send('POST', '/v1/organizations/o1/invitations', {body: {}, headers: {cookie, 'content-type': 'application/json'}})).body.code, 'origin');
  assert.equal((await send('DELETE', '/v1/organizations/o1/invitations/i1', {headers: {cookie}})).status, 403);
  assert.deepEqual(calls, []);
});

test('a new invitation takes defaults, is checked, and its answer carries the code and a link with it in the fragment', async () => {
  const {change, calls} = serve({create: async (_user, _org, input) => ({decision: 'allow', item: {id: 'i1', code: 'join-AAAA-BBBB-CCCC-DDDD', ...input}})});
  const made = await change('POST', '/v1/organizations/o1/invitations', {});
  assert.equal(made.status, 201);
  assert.equal(made.body.link, origin + '/#/join/join-AAAA-BBBB-CCCC-DDDD');
  assert.deepEqual(calls[0].slice(1, 3), ['u1', 'o1']);
  assert.deepEqual(calls[0][3], {role: 'member', maxUses: 1, hours: 168, workspaceId: null, workspaceRole: null});
  const wrong = [[{role: 'owner'}, 'role'], [{maxUses: 0}, 'max_uses'], [{maxUses: 101}, 'max_uses'], [{maxUses: '2'}, 'max_uses'], [{expiresInHours: 721}, 'expires'], [{expiresInHours: 0.5}, 'expires'],
    [{workspaceRole: 'viewer'}, 'workspace'], [{role: 'administrator', workspaceId: 'w1', workspaceRole: 'viewer'}, 'workspace'], [{workspaceId: 'a b', workspaceRole: 'viewer'}, 'workspace'],
    [{workspaceId: 'w1'}, 'workspace_role'], [{workspaceId: 'w1', workspaceRole: 'owner'}, 'workspace_role']];
  for (const [input, code] of wrong) assert.equal((await change('POST', '/v1/organizations/o1/invitations', input)).body.code, code, JSON.stringify(input));
  assert.equal(calls.length, 1, 'nothing wrong reached the data');
  assert.deepEqual(readInvitation({role: 'member', workspaceId: 'w1', workspaceRole: 'viewer', maxUses: 5, expiresInHours: 1}), {role: 'member', maxUses: 5, hours: 1, workspaceId: 'w1', workspaceRole: 'viewer'});
});

test('listing and revoking answer 404 for outsiders, 403 for members and the problems named', async () => {
  const answers = {o1: {decision: 'allow', items: [{id: 'i1'}]}, o2: {decision: 'hide'}, o3: {decision: 'forbid'}};
  const {read, change, send} = serve({list: async (_user, id) => answers[id], create: async (_user, id) => answers[id] ?? {problem: id},
    revoke: async (_user, _org, id) => id === 'i1' ? {decision: 'allow'} : {problem: 'target'}});
  assert.deepEqual((await read('/v1/organizations/o1/invitations')).body, {items: [{id: 'i1'}]});
  assert.equal((await read('/v1/organizations/o2/invitations')).status, 404);
  assert.equal((await read('/v1/organizations/o3/invitations')).status, 403);
  assert.equal((await change('POST', '/v1/organizations/o2/invitations', {})).status, 404);
  assert.equal((await change('POST', '/v1/organizations/o3/invitations', {})).status, 403);
  assert.equal((await change('POST', '/v1/organizations/limit/invitations', {})).body.code, 'invitation_limit');
  assert.equal((await change('POST', '/v1/organizations/workspace/invitations', {})).body.code, 'workspace');
  assert.equal((await send('DELETE', '/v1/organizations/o1/invitations/i1', {headers: {cookie, origin}})).status, 200);
  assert.equal((await send('DELETE', '/v1/organizations/o1/invitations/zz', {headers: {cookie, origin}})).status, 404);
  assert.equal((await send('PUT', '/v1/organizations/o1/invitations', {headers: {cookie, origin}})).status, 405);
});
