import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {createJoinApi} from '../src/server/invitation-join.mjs';
import {invitationDigest} from '../src/server/invitations.mjs';
import {memoryLimits} from '../src/server/limits.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);
const good = 'join-AAAA-BBBB-CCCC-DDDD';

/** A server over fake invitation data that knows one code; `calls` records what reached it. */
function serve({trustedProxies = undefined} = {}) {
  const calls = [];
  const data = {
    async preview(digest) { calls.push(['preview', digest]); return digest === invitationDigest(good) ? {organization: 'Acme', role: 'member', workspace: null, workspaceRole: null} : null; },
    async accept(user, digest, from) { calls.push(['accept', user, digest, from]); return digest === invitationDigest(good) ? {decision: 'allow', joined: true, organization: {id: 'o1', address: 'acme', name: 'Acme', role: 'member'}} : {problem: 'invalid'}; },
  };
  const join = createJoinApi({data, limits: memoryLimits(), trustedProxies, origin, sessions: {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null}});
  const server = application({projects: new Map(), store: {}, organizations: join});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers, socket: {remoteAddress: '198.51.100.7'}});
    server.emit('request', request, {writeHead(status, headers) { this.status = status; this.headers = headers; }, end(text) { resolve({status: this.status, headers: this.headers, body: text ? JSON.parse(text) : null}); }});
  });
  const post = (url, body, extra = {}) => send('POST', url, {body, headers: {origin, 'content-type': 'application/json', ...extra}});
  return {calls, send, post};
}

test('previewing needs no account but needs the exact origin, a JSON body and a valid code', async () => {
  const {post, send, calls} = serve();
  const seen = await post('/v1/invitations/preview', {code: good.toLowerCase()});
  assert.deepEqual([seen.status, seen.body.organization], [200, 'Acme']);
  assert.equal((await send('POST', '/v1/invitations/preview', {body: {code: good}, headers: {'content-type': 'application/json'}})).body.code, 'origin');
  assert.equal((await send('GET', '/v1/invitations/preview')).status, 405);
  assert.equal((await post('/v1/invitations/preview', [])).status, 400);
  for (const code of ['', 5, 'join-AAAA', 'join-AAAA-BBBB-CCCC-EEEE']) assert.equal((await post('/v1/invitations/preview', {code})).body.code, 'invitation_invalid');
  assert.deepEqual(calls.map(call => call[0]), ['preview', 'preview'], 'a code that cannot be one never reaches the data');
});

test('accepting needs a signed-in person, and says the same for a malformed, unknown or used-up code', async () => {
  const {post, calls} = serve();
  assert.equal((await post('/v1/invitations/accept', {code: good})).status, 401);
  const joined = await post('/v1/invitations/accept', {code: good}, {cookie});
  assert.deepEqual([joined.status, joined.body], [200, {joined: true, organization: {id: 'o1', address: 'acme', name: 'Acme', role: 'member'}}]);
  const other = await post('/v1/invitations/accept', {code: 'join-AAAA-BBBB-CCCC-EEEE'}, {cookie});
  const malformed = await post('/v1/invitations/accept', {code: 'nonsense'}, {cookie});
  assert.deepEqual([other.status, other.body.code], [404, 'invitation_invalid']);
  assert.deepEqual(malformed.body, other.body);
  assert.deepEqual(calls.filter(call => call[0] === 'accept').map(call => call[1]), ['u1', 'u1']);
});

test('wrong codes are counted: after twenty a person is told to wait, and the right code waits too', async () => {
  const {post} = serve();
  let last;
  for (let index = 0; index < 20; index++) last = await post('/v1/invitations/accept', {code: 'join-AAAA-BBBB-CCCC-EEEE'}, {cookie});
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers['retry-after']) > 0);
  assert.equal((await post('/v1/invitations/accept', {code: good}, {cookie})).status, 429);
});

test('previews are limited by address only where trusted proxies are configured', async () => {
  const open = serve();
  for (let index = 0; index < 25; index++) assert.equal((await open.post('/v1/invitations/preview', {code: 'join-AAAA-BBBB-CCCC-EEEE'})).status, 404);
  const proxied = serve({trustedProxies: parseTrustedProxies('none')});
  let last;
  for (let index = 0; index < 20; index++) last = await proxied.post('/v1/invitations/preview', {code: 'join-AAAA-BBBB-CCCC-EEEE'});
  assert.equal(last.status, 429);
  assert.equal((await proxied.post('/v1/invitations/preview', {code: good})).status, 429);
});
