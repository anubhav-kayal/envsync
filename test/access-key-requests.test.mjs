import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';
import {keyDigest, newKey} from '../src/server/tokens.mjs';

const writer = 'w'.repeat(32);
const origin = 'https://envsync.example.invalid';
const published = [];

/** A server with fake keys: `table` maps a key to what lookup returns, `roles` maps a person to their role on billing, and `lacking` names people whose organization requires a second factor they do not have. */
function serve({table = new Map(), roles = {}, lacking = new Set()} = {}) {
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer}]]),
    store: {
      list: async () => [], getPolicy: async () => null, activity: async () => ({items: [], next: null}),
      insert: async (project, id, report, event) => { published.push(event); return {id, receivedAt: 'now'}; },
    },
    accounts: {route: async () => false, origin, userOf: async () => null},
    directory: {roleOf: async (user, project) => roles[user] && project === 'billing' ? {role: roles[user], name: 'Ann'} : null, lacksRequiredFactor: async user => lacking.has(user)},
    keys: {find: async key => table.get(keyDigest(key)) ?? null},
  });
  return (method, url, headers = {}, body = '') => new Promise(resolve => {
    server.emit('request', Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {method, url, headers}), {
      writeHead(status) { this.status = status; },
      end(data) { resolve({status: this.status, body: data}); },
    });
  });
}
const personal = (permissions, userId = 'ann') => ({id: 'k1', name: 'Laptop', kind: 'personal', userId, project: null, permissions});
const service = (permissions, project = 'billing') => ({id: 'k2', name: 'CI', kind: 'service', userId: null, project, permissions});
const bearer = key => ({authorization: 'Bearer ' + key});

test('a personal key reads what its permission opens and its owner can see', async () => {
  const key = newKey();
  const request = serve({table: new Map([[keyDigest(key), personal(['reports:read'])]]), roles: {ann: 'viewer'}});
  assert.equal((await request('GET', '/v1/projects/billing/scans', bearer(key))).status, 200);
  assert.equal((await request('GET', '/v1/projects/billing/policy', bearer(key))).status, 200);
});

test('a key never exceeds its owner\'s current access', async () => {
  const key = newKey();
  const table = new Map([[keyDigest(key), personal(['reports:read', 'policy:write'])]]);
  // The owner is a viewer now, so the key cannot read activity or edit policy, however it was made.
  const viewer = serve({table, roles: {ann: 'viewer'}});
  assert.equal((await viewer('GET', '/v1/projects/billing/activity', bearer(key))).status, 403);
  assert.equal((await viewer('PATCH', '/v1/projects/billing/policy', {...bearer(key), 'if-match': '"0"', 'content-type': 'application/merge-patch+json'}, '{}')).status, 403);
  // The owner left the project: it is not found, the same as one that never existed.
  const gone = serve({table, roles: {}});
  const hidden = await gone('GET', '/v1/projects/billing/scans', bearer(key));
  assert.deepEqual(hidden, await gone('GET', '/v1/projects/nothing/scans', bearer(key)));
  assert.equal(hidden.status, 404);
  // The owner became a maintainer: the same key now reads activity.
  assert.equal((await serve({table, roles: {ann: 'maintainer'}})('GET', '/v1/projects/billing/activity', bearer(key))).status, 200);
});

test('a service key is limited to its permission and its own project, and publishes under its own name', async () => {
  const key = newKey();
  const request = serve({table: new Map([[keyDigest(key), service(['reports:write'])]])});
  const id = 'e0c1b3a2-1111-4222-8333-444455556666';
  const report = JSON.stringify({version: 1, revision: 'a'.repeat(40), findings: [], checks: []});
  assert.equal((await request('GET', '/v1/projects/billing/scans', bearer(key))).status, 403, 'it cannot read what it was not given');
  assert.equal((await request('POST', '/v1/projects/other/scans', {...bearer(key), 'idempotency-key': id}, report)).status, 404, 'another project');
  const saved = await request('POST', '/v1/projects/billing/scans', {...bearer(key), 'idempotency-key': id}, report);
  assert.equal(saved.status, 201);
  assert.deepEqual([published.at(-1).actor.kind, published.at(-1).actor.label], ['access_key', 'Key CI']);
});

test('an unknown, revoked or malformed key is a wrong credential, and the key is never in the answer', async () => {
  const key = newKey();
  const request = serve();
  for (const bad of [key, 'esk1_short', 'x'.repeat(40)]) {
    const answer = await request('GET', '/v1/projects/billing/scans', bearer(bad));
    assert.equal(answer.status, 401);
    assert.ok(!answer.body.includes(bad));
  }
});

test('without accounts a key is not looked at', async () => {
  const key = newKey();
  const server = application({projects: new Map([['billing', {reader: 'r'.repeat(32), writer}]]), store: {list: async () => []}});
  const status = await new Promise(resolve => server.emit('request', Object.assign(Readable.from([]), {
    method: 'GET', url: '/v1/projects/billing/scans', headers: bearer(key),
  }), {writeHead(code) { this.status = code; }, end() { resolve(this.status); }}));
  assert.equal(status, 401);
});

test('a revoked key fails on its next request', async () => {
  const key = newKey();
  const table = new Map([[keyDigest(key), personal(['reports:read'])]]);
  const request = serve({table, roles: {ann: 'viewer'}});
  assert.equal((await request('GET', '/v1/projects/billing/scans', bearer(key))).status, 200);
  table.delete(keyDigest(key));
  assert.equal((await request('GET', '/v1/projects/billing/scans', bearer(key))).status, 401);
});

test('turning off file credentials refuses them for that project only, and keys keep working', async () => {
  const key = newKey();
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer}], ['other', {reader: 'q'.repeat(32), writer}]]),
    store: {list: async () => [], getPolicy: async () => null},
    accounts: {route: async () => false, origin, userOf: async () => null},
    directory: {acceptsFileCredentials: async project => project !== 'billing', roleOf: async () => ({role: 'viewer', name: 'Ann'}), lacksRequiredFactor: async () => false},
    keys: {find: async presented => presented === key ? personal(['reports:read']) : null},
  });
  const status = (url, token) => new Promise(resolve => server.emit('request', Object.assign(Readable.from([]), {method: 'GET', url, headers: {authorization: 'Bearer ' + token}}),
    {writeHead(code) { this.status = code; }, end() { resolve(this.status); }}));
  assert.equal(await status('/v1/projects/billing/scans', 'r'.repeat(32)), 401, 'refused as a wrong credential');
  assert.equal(await status('/v1/projects/other/scans', 'q'.repeat(32)), 200);
  assert.equal(await status('/v1/projects/billing/scans', key), 200);
});

test('a personal key stops working while its owner lacks the second factor their organization requires, and a service key is not stopped', async () => {
  const key = newKey();
  const table = new Map([[keyDigest(key), personal(['reports:read'])]]);
  const blocked = await serve({table, roles: {ann: 'maintainer'}, lacking: new Set(['ann'])})('GET', '/v1/projects/billing/scans', bearer(key));
  assert.equal(blocked.status, 403);
  assert.equal(JSON.parse(blocked.body).code, 'factor_required');
  assert.equal(blocked.body.includes(key), false);
  assert.equal((await serve({table, roles: {ann: 'maintainer'}})('GET', '/v1/projects/billing/scans', bearer(key))).status, 200, 'it works again once they have one');
  const serviceKey = newKey();
  const open = serve({table: new Map([[keyDigest(serviceKey), service(['reports:read'])]]), lacking: new Set(['ann'])});
  assert.equal((await open('GET', '/v1/projects/billing/scans', bearer(serviceKey))).status, 200);
});
