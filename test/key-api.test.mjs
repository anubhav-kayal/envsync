import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createKeyApi} from '../src/server/key-api.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);
const methods = ['listPersonal', 'createPersonal', 'revokePersonal', 'listService', 'createService', 'revokeService', 'madeBy'];

/** A server over fake key data; `calls` records what reached it, and `age` is how long ago the session signed in. */
function serve(data = {}, age = 0) {
  const calls = [];
  const fake = Object.fromEntries(methods.map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return data[name]?.(...args);
  }]));
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date(Date.now() - age)} : null};
  const organizations = createKeyApi({data: /** @type {any} */ (fake), sessions, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  const change = (method, url, body) => send(method, url, {body, headers: {cookie, origin, 'content-type': 'application/json'}});
  return {calls, send, change, read: url => send('GET', url, {headers: {cookie}})};
}
const good = {name: 'CI', permissions: ['reports:write']};

test('key routes need a signed-in person, and changes the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/me/keys')).status, 401);
  assert.equal((await send('POST', '/v1/me/keys', {body: good, headers: {cookie, 'content-type': 'application/json'}})).body.code, 'origin');
  assert.equal((await send('DELETE', '/v1/me/keys/k1', {headers: {cookie}})).status, 403);
  assert.deepEqual(calls, []);
});

test('a new personal key is checked, needs a recent sign-in, and the answer carries the key once', async () => {
  const {change, read, calls} = serve({createPersonal: async (_user, input) => ({decision: 'allow', item: {id: 'k1', hint: 'esk1_AbCd', ...input}, key: 'esk1_' + 'A'.repeat(43)}),
    listPersonal: async () => [{id: 'k1', hint: 'esk1_AbCd', name: 'CI'}]});
  const made = await change('POST', '/v1/me/keys', good);
  assert.equal(made.status, 201);
  assert.equal(made.body.key, 'esk1_' + 'A'.repeat(43));
  assert.deepEqual(calls[0].slice(1), ['u1', {name: 'CI', permissions: ['reports:write'], expiresAt: null}]);
  const listed = await read('/v1/me/keys');
  assert.ok(!JSON.stringify(listed.body).includes('A'.repeat(43)), 'a list never carries a key');
  for (const [input, code] of [[{}, 'name'], [{name: 'CI'}, 'permissions'], [{...good, permissions: ['admin']}, 'permissions'], [{...good, expiresAt: '2001-01-01'}, 'expires']]) {
    assert.equal((await change('POST', '/v1/me/keys', input)).body.code, code, JSON.stringify(input));
  }
  assert.equal(calls.filter(call => call[0] === 'createPersonal').length, 1, 'nothing wrong reached the data');
});

test('a sign-in older than ten minutes cannot make a key, but can still list and revoke', async () => {
  const {change, read} = serve({createPersonal: async () => ({decision: 'allow', item: {}, key: 'k'}), listPersonal: async () => [], revokePersonal: async () => ({decision: 'allow'})}, 11 * 60000);
  assert.equal((await change('POST', '/v1/me/keys', good)).body.code, 'recent_signin');
  assert.equal((await read('/v1/me/keys')).status, 200);
  assert.equal((await change('DELETE', '/v1/me/keys/k1')).status, 200);
});

test('the limit answers 409, and revoking a key that is not the person\'s answers 404', async () => {
  const {change} = serve({createPersonal: async () => ({problem: 'limit'}), revokePersonal: async (_user, id) => id === 'k1' ? {decision: 'allow'} : {decision: 'hide'}});
  assert.equal((await change('POST', '/v1/me/keys', good)).body.code, 'key_limit');
  assert.equal((await change('DELETE', '/v1/me/keys/k1')).status, 200);
  assert.equal((await change('DELETE', '/v1/me/keys/other')).status, 404);
});

test('service keys of a project: listed, made with a recent sign-in, revoked, and refused or hidden by the answer', async () => {
  const answers = {p1: {decision: 'allow', items: [{id: 'k2'}]}, p2: {decision: 'hide'}, p3: {decision: 'forbid'}};
  const {read, change, calls} = serve({listService: async (_user, id) => answers[id],
    createService: async (_user, id, input) => id === 'p1' ? {decision: 'allow', item: {id: 'k2', ...input}, key: 'esk1_' + 'B'.repeat(43)} : id === 'full' ? {problem: 'limit'} : answers[id],
    revokeService: async (_user, _project, id) => id === 'k2' ? {decision: 'allow'} : {decision: 'hide'}});
  assert.deepEqual((await read('/v1/projects/p1/keys')).body, {items: [{id: 'k2'}]});
  assert.equal((await read('/v1/projects/p2/keys')).status, 404);
  assert.equal((await read('/v1/projects/p3/keys')).status, 403);
  const made = await change('POST', '/v1/projects/p1/keys', good);
  assert.deepEqual([made.status, made.body.key], [201, 'esk1_' + 'B'.repeat(43)]);
  assert.equal((await change('POST', '/v1/projects/p3/keys', good)).status, 403);
  assert.equal((await change('POST', '/v1/projects/p2/keys', good)).status, 404);
  assert.equal((await change('POST', '/v1/projects/full/keys', good)).body.code, 'key_limit');
  assert.equal((await change('POST', '/v1/projects/p1/keys', {name: 'x'})).body.code, 'permissions');
  assert.equal((await change('DELETE', '/v1/projects/p1/keys/k2')).status, 200);
  assert.equal((await change('DELETE', '/v1/projects/p1/keys/zz')).status, 404);
  assert.deepEqual(calls.find(call => call[0] === 'revokeService').slice(1, 4), ['u1', 'p1', 'k2']);
});

test('the keys a person made are listed before they are removed, for those who manage people', async () => {
  const {read, calls} = serve({madeBy: async (_user, org) => org === 'o1' ? {decision: 'allow', items: [{id: 'k2', name: 'CI', project: 'p1'}]} : {decision: 'forbid'}});
  assert.deepEqual((await read('/v1/organizations/o1/members/u2/service-keys')).body, {items: [{id: 'k2', name: 'CI', project: 'p1'}]});
  assert.equal((await read('/v1/organizations/o9/members/u2/service-keys')).status, 403);
  assert.deepEqual(calls[0].slice(1), ['u1', 'o1', 'u2']);
});

test('making a service key where the organization requires a second factor asks for one first', async () => {
  const {change} = serve({createService: async () => ({problem: 'factor'})});
  const refused = await change('POST', '/v1/projects/p1/keys', {name: 'CI', permissions: ['reports:read']});
  assert.deepEqual([refused.status, refused.body.code], [403, 'factor_required']);
});
