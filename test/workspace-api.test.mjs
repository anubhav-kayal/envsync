import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';
import {createWorkspaceApi} from '../src/server/workspace-api.mjs';
import {NameInUse} from '../src/server/workspaces.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

/** A server over fake workspace data; `calls` records what reached it. */
function serve(data = {}) {
  const calls = [];
  const fake = Object.fromEntries(['list', 'get', 'create', 'update', 'members', 'setMember', 'removeMember', 'remove'].map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return data[name]?.(...args);
  }]));
  const organizations = createWorkspaceApi({data: /** @type {any} */ (fake), sessions: {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null}, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  const change = (method, url, body) => send(method, url, {body, headers: {cookie, origin, 'content-type': 'application/json'}});
  return {calls, send, change, read: url => send('GET', url, {headers: {cookie}})};
}

test('every workspace route needs a signed-in person, and every change the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/organizations/o1/workspaces')).status, 401);
  assert.equal((await send('PATCH', '/v1/workspaces/w1', {body: {name: 'A'}, headers: {cookie, 'content-type': 'application/json'}})).body.code, 'origin');
  assert.equal((await send('DELETE', '/v1/workspaces/w1/members/u2', {headers: {cookie}})).status, 403);
  assert.deepEqual(calls, []);
});

test('listing and reading answer 404 for what the person may not see and 403 for what they may not manage', async () => {
  const answers = {o1: {decision: 'allow', items: [{id: 'w1'}]}, o2: {decision: 'hide'}, w1: {decision: 'allow', item: {id: 'w1'}}, w2: {decision: 'hide'}, w3: {decision: 'forbid'}};
  const {read} = serve({list: async (_user, id) => answers[id], get: async (_user, id) => answers[id], members: async (_user, id) => answers[id]});
  assert.deepEqual((await read('/v1/organizations/o1/workspaces')).body, {items: [{id: 'w1'}]});
  assert.equal((await read('/v1/organizations/o2/workspaces')).status, 404);
  assert.deepEqual((await read('/v1/workspaces/w1')).body, {id: 'w1'});
  assert.equal((await read('/v1/workspaces/w2')).status, 404);
  assert.equal((await read('/v1/workspaces/w3/members')).status, 403);
});

test('creating and renaming check the name and description, and a taken name is a conflict', async () => {
  const {change, calls} = serve({create: async (_user, _org, input) => ({decision: 'allow', item: input}), update: async () => { throw new NameInUse(); }});
  assert.equal((await change('POST', '/v1/organizations/o1/workspaces', {})).body.code, 'name');
  assert.equal((await change('POST', '/v1/organizations/o1/workspaces', {name: 'A', description: 'x'.repeat(501)})).body.code, 'description');
  assert.equal((await change('POST', '/v1/organizations/o1/workspaces', {name: 'A', description: 5})).body.code, 'description');
  const made = await change('POST', '/v1/organizations/o1/workspaces', {name: ' Payments '});
  assert.deepEqual([made.status, made.body], [201, {name: 'Payments', description: ''}]);
  assert.equal((await change('PATCH', '/v1/workspaces/w1', {})).body.code, 'body');
  assert.equal((await change('PATCH', '/v1/workspaces/w1', {name: ''})).body.code, 'name');
  assert.equal((await change('PATCH', '/v1/workspaces/w1', {name: 'B'})).body.code, 'name_taken');
  assert.deepEqual(calls.map(call => call[0]), ['create', 'update']);
});

test('putting a person in a workspace names one of three roles, and removing carries no body', async () => {
  const {change, send, calls} = serve({setMember: async (_user, _id, target) => target === 'bad' ? {problem: 'target'} : {decision: 'allow'}, removeMember: async () => ({decision: 'hide'})});
  for (const role of ['owner', 'administrator', 5, undefined]) assert.equal((await change('PUT', '/v1/workspaces/w1/members/u2', {role})).body.code, 'role');
  assert.equal((await change('PUT', '/v1/workspaces/w1/members/u2', {role: 'consumer'})).status, 200);
  assert.equal((await change('PUT', '/v1/workspaces/w1/members/bad', {role: 'viewer'})).body.code, 'target');
  assert.equal((await send('DELETE', '/v1/workspaces/w1/members/u2', {headers: {cookie, origin}})).status, 404);
  assert.deepEqual(calls.map(call => call[0]), ['setMember', 'setMember', 'removeMember']);
});

test('deleting a workspace is a change by the exact origin, and answers 404 or 403 as the role table says', async () => {
  const outcomes = {w1: {decision: 'allow'}, w2: {decision: 'forbid'}, w3: {decision: 'hide'}};
  const {send, calls} = serve({remove: async (_user, id) => outcomes[id.replace('p', 'w')]});
  const url = id => '/v1/workspaces/w' + id;
  assert.equal((await send('DELETE', url('1'), {headers: {cookie}})).body.code, 'origin');
  assert.deepEqual(calls, []);
  const answers = [];
  for (const id of ['1', '2', '3']) answers.push((await send('DELETE', url(id), {headers: {cookie, origin}})).status);
  assert.deepEqual(answers, [200, 403, 404]);
});
