import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

const reader = 'r'.repeat(32);
function serve({role, user = 'u1'}) {
  const server = application({
    projects: new Map([['billing', {reader, writer: 'w'.repeat(32)}]]),
    store: {list: async () => [], getPolicy: async () => null},
    accounts: {route: async () => false, origin: 'https://envsync.example.invalid', userOf: async request => request.headers.cookie === 'session' ? user : null},
    directory: {roleOf: async (_user, project) => role && project === 'billing' ? {role, name: 'Ann'} : null},
  });
  return (method, url, headers = {}) => new Promise(resolve => {
    server.emit('request', Object.assign(Readable.from([]), {method, url, headers}), {
      writeHead(status) { this.status = status; },
      end(data) { resolve({status: this.status, body: data}); },
    });
  });
}

test('a signed-in person is allowed by role, hidden when not a member, and unknown without a session', async () => {
  const member = serve({role: 'viewer'});
  assert.equal((await member('GET', '/v1/projects/billing/scans', {cookie: 'session'})).status, 200);
  assert.equal((await member('GET', '/v1/projects/billing/scans')).status, 401);
  assert.equal((await member('GET', '/v1/projects/billing/activity', {cookie: 'session'})).status, 403);
  const stranger = serve({role: null});
  const hidden = await stranger('GET', '/v1/projects/billing/scans', {cookie: 'session'});
  const missing = await stranger('GET', '/v1/projects/nothing/scans', {cookie: 'session'});
  assert.deepEqual(hidden, missing);
  assert.equal(hidden.status, 404);
});

test('a file credential is allowed before any person is looked up', async () => {
  let looked = false;
  const server = application({
    projects: new Map([['billing', {reader, writer: 'w'.repeat(32)}]]), store: {list: async () => []},
    accounts: {route: async () => false, origin: 'https://x.invalid', userOf: async () => { looked = true; return 'u1'; }},
    directory: {roleOf: async () => null},
  });
  const status = await new Promise(resolve => server.emit('request', Object.assign(Readable.from([]), {
    method: 'GET', url: '/v1/projects/billing/scans', headers: {authorization: 'Bearer ' + reader},
  }), {writeHead(code) { this.status = code; }, end() { resolve(this.status); }}));
  assert.equal(status, 200);
  assert.equal(looked, false);
});

test('without accounts a cookie is never treated as a person', async () => {
  const server = application({projects: new Map([['billing', {reader, writer: 'w'.repeat(32)}]]), store: {list: async () => []}});
  const status = await new Promise(resolve => server.emit('request', Object.assign(Readable.from([]), {
    method: 'GET', url: '/v1/projects/billing/scans', headers: {cookie: 'session'},
  }), {writeHead(code) { this.status = code; }, end() { resolve(this.status); }}));
  assert.equal(status, 401);
});
