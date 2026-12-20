import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createProjectApi} from '../src/server/project-api.mjs';
import {projectIdFrom} from '../src/server/projects.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

/** A server over fake project data; `calls` records what reached it. */
function serve(data = {}, shared = {}) {
  const calls = [];
  const access = Object.fromEntries(['setRestricted', 'setFileCredentials', 'people', 'allow', 'disallow', 'move'].map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return shared[name]?.(...args);
  }]));
  const fake = Object.fromEntries(['list', 'get', 'create', 'update', 'remove'].map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return data[name]?.(...args);
  }]));
  const organizations = createProjectApi({data: /** @type {any} */ (fake), access: /** @type {any} */ (access), sessions: {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null}, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  return {calls, send, change: (method, url, body) => send(method, url, {body, headers: {cookie, origin, 'content-type': 'application/json'}}), read: url => send('GET', url, {headers: {cookie}})};
}

test('a project id is made from its name, valid as a path segment, and differs between projects of one name', () => {
  const ids = new Set(Array.from({length: 20}, () => projectIdFrom('Billing API')));
  assert.equal(ids.size, 20);
  for (const id of ids) assert.match(id, /^billing-api-[0-9a-f]{6}$/);
  assert.match(projectIdFrom('!!!'), /^project-[0-9a-f]{6}$/);
  assert.match(projectIdFrom('é'.repeat(200) + 'x'.repeat(200)), /^[A-Za-z0-9_.-]{1,100}$/);
});

test('project routes need a signed-in person, and every change the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/projects/p1')).status, 401);
  assert.equal((await send('POST', '/v1/workspaces/w1/projects', {body: {name: 'A'}, headers: {cookie, 'content-type': 'application/json'}})).body.code, 'origin');
  assert.deepEqual(calls, []);
});

test('reading answers 404 for what the person may not see, and the project routes of reports are left alone', async () => {
  const {read, send, calls} = serve({get: async (_user, id) => id === 'p1' ? {decision: 'allow', item: {id}} : {decision: 'hide'}, list: async () => ({decision: 'allow', items: []})});
  assert.deepEqual((await read('/v1/projects/p1')).body, {id: 'p1'});
  assert.equal((await read('/v1/projects/p2')).status, 404);
  assert.deepEqual((await read('/v1/workspaces/w1/projects')).body, {items: []});
  const before = calls.length;
  assert.equal((await send('GET', '/v1/projects/p1/scans', {headers: {cookie}})).status, 401, 'handled by the report routes, not by these');
  assert.equal(calls.length, before);
});

test('creating and editing check the name and description, and a role that may not is 403', async () => {
  const {change, calls} = serve({create: async (_user, _ws, input) => ({decision: 'allow', item: input}), update: async () => ({decision: 'forbid'})});
  assert.equal((await change('POST', '/v1/workspaces/w1/projects', {})).body.code, 'name');
  assert.equal((await change('POST', '/v1/workspaces/w1/projects', {name: 'A', description: 'x'.repeat(501)})).body.code, 'description');
  const made = await change('POST', '/v1/workspaces/w1/projects', {name: ' Billing '});
  assert.deepEqual([made.status, made.body], [201, {name: 'Billing', description: ''}]);
  assert.equal((await change('PATCH', '/v1/projects/p1', {})).body.code, 'body');
  assert.equal((await change('PATCH', '/v1/projects/p1', {name: ' '})).body.code, 'name');
  assert.equal((await change('PATCH', '/v1/projects/p1', {description: 'ok'})).status, 403);
  assert.deepEqual(calls.map(call => call[0]), ['create', 'update']);
});

test('deleting a project is a change by the exact origin, and answers 404 or 403 as the role table says', async () => {
  const outcomes = {w1: {decision: 'allow'}, w2: {decision: 'forbid'}, w3: {decision: 'hide'}};
  const {send, calls} = serve({remove: async (_user, id) => outcomes[id.replace('p', 'w')]});
  const url = id => '/v1/projects/p' + id;
  assert.equal((await send('DELETE', url('1'), {headers: {cookie}})).body.code, 'origin');
  assert.deepEqual(calls, []);
  const answers = [];
  for (const id of ['1', '2', '3']) answers.push((await send('DELETE', url(id), {headers: {cookie, origin}})).status);
  assert.deepEqual(answers, [200, 403, 404]);
});

test('restricting takes true or false, and only administrators may', async () => {
  const {change, calls} = serve({}, {setRestricted: async (_user, id, restricted) => id === 'p2' ? {decision: 'forbid'} : {decision: 'allow', item: {id, restricted}}});
  for (const restricted of ['yes', 1, undefined, null]) assert.equal((await change('PUT', '/v1/projects/p1/restriction', {restricted})).body.code, 'restricted');
  assert.deepEqual((await change('PUT', '/v1/projects/p1/restriction', {restricted: true})).body, {id: 'p1', restricted: true});
  assert.equal((await change('PUT', '/v1/projects/p2/restriction', {restricted: false})).status, 403);
  assert.deepEqual(calls.map(call => call.slice(0, 4)), [['setRestricted', 'u1', 'p1', true], ['setRestricted', 'u1', 'p2', false]]);
});

test('the file-credential switch takes true or false, and only administrators may', async () => {
  const {change, calls} = serve({}, {setFileCredentials: async (_user, id, accept) => id === 'p2' ? {decision: 'forbid'} : {decision: 'allow', item: {id, fileCredentials: accept}}});
  for (const accept of ['no', 0, undefined, null]) assert.equal((await change('PUT', '/v1/projects/p1/file-credentials', {accept})).body.code, 'accept');
  assert.deepEqual((await change('PUT', '/v1/projects/p1/file-credentials', {accept: false})).body, {id: 'p1', fileCredentials: false});
  assert.equal((await change('PUT', '/v1/projects/p2/file-credentials', {accept: true})).status, 403);
  assert.deepEqual(calls.map(call => call.slice(0, 4)), [['setFileCredentials', 'u1', 'p1', false], ['setFileCredentials', 'u1', 'p2', true]]);
});

test('listing people for a project and moving it answer as the role table says, and a bad person is 400', async () => {
  const {change, read, send, calls} = serve({}, {
    people: async (_user, id) => id === 'p1' ? {decision: 'allow', items: [{userId: 'u2'}]} : {decision: 'hide'},
    allow: async (_user, _id, target) => target === 'bad' ? {problem: 'target'} : {decision: 'allow'},
    disallow: async () => ({decision: 'forbid'}),
    move: async (_user, _id, workspace) => workspace === 'same' ? {problem: 'target'} : {decision: 'allow'},
  });
  assert.deepEqual((await read('/v1/projects/p1/people')).body, {items: [{userId: 'u2'}]});
  assert.equal((await read('/v1/projects/p2/people')).status, 404);
  const headers = {cookie, origin};
  assert.equal((await send('PUT', '/v1/projects/p1/people/u2', {headers})).status, 200);
  assert.equal((await send('PUT', '/v1/projects/p1/people/bad', {headers})).body.code, 'target');
  assert.equal((await send('DELETE', '/v1/projects/p1/people/u2', {headers})).status, 403);
  assert.equal((await change('POST', '/v1/projects/p1/move', {workspaceId: 5})).body.code, 'target');
  assert.equal((await change('POST', '/v1/projects/p1/move', {workspaceId: 'a b'})).body.code, 'target');
  assert.equal((await change('POST', '/v1/projects/p1/move', {workspaceId: 'same'})).body.code, 'target');
  assert.equal((await change('POST', '/v1/projects/p1/move', {workspaceId: 'w2'})).status, 200);
  assert.deepEqual(calls.at(-1), ['move', 'u1', 'p1', 'w2', null]);
});
