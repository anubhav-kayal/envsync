import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {metricRoute} from '../src/server/metrics.mjs';
import {createSecurityApi} from '../src/server/security-record.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

function serve(list) {
  const calls = [];
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null};
  const organizations = createSecurityApi({data: /** @type {any} */ ({list: async (...args) => { calls.push(args); return list(...args); }}), sessions, origin});
  const server = application({projects: new Map(), store: {}, organizations});
  const get = (url, headers = {cookie}) => new Promise(resolve => {
    const request = Object.assign(Readable.from([]), {method: 'GET', url, headers});
    server.emit('request', request, {writeHead(status) { this.status = status; }, end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); }});
  });
  return {get, calls};
}
const row = {id: '7', occurredAt: '2026-01-02T03:04:05Z', actorKind: 'person', actorId: 'u1', actorLabel: 'Ola Owner', action: 'key.created', subjectKind: 'key', subjectId: 'k1', subjectLabel: 'CI', detail: {kind: 'personal'}, address: null};

test('the security record needs a signed-in person and lists only their own, in the same shape as other activity', async () => {
  const {get, calls} = serve(async () => ({items: [row], next: null}));
  assert.equal((await get('/v1/me/security', {})).status, 401);
  assert.equal(calls.length, 0);
  const found = await get('/v1/me/security');
  assert.equal(found.status, 200);
  assert.deepEqual(found.body, {items: [{id: '7', occurredAt: '2026-01-02T03:04:05Z', actor: {kind: 'person', id: 'u1', label: 'Ola Owner'}, action: 'key.created',
    subject: {kind: 'key', id: 'k1', label: 'CI'}, detail: {kind: 'personal'}}], next: null});
  assert.equal(calls[0][0], 'u1');
});

test('filters are read as for any activity and a bad one is refused before the data is asked', async () => {
  const {get, calls} = serve(async () => ({items: [], next: null}));
  await get('/v1/me/security?action=key.revoked&limit=10');
  assert.deepEqual([calls[0][1].action, calls[0][1].limit], ['key.revoked', 10]);
  assert.equal((await get('/v1/me/security?limit=0')).body.code, 'filter');
  assert.equal((await get('/v1/me/security?who=me')).status, 400);
  assert.equal(calls.length, 1);
});

test('the metrics name the record as its own group', () => {
  assert.equal(metricRoute('/v1/me/security'), 'security');
});
