import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {publicationEvent} from '../src/server/activity.mjs';
import {filePrincipal, oidcPrincipal} from '../src/server/principal.mjs';
import {application} from '../src/server/server.mjs';
import {parseTrustedProxies} from '../src/server/client-address.mjs';

const writer = 'w'.repeat(32);
const key = '24a5fb33-3666-4d73-8dd1-81f5e46e30e8';

function post(server, path, body, socket) {
  return new Promise(resolve => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: path, socket,
      headers: {authorization: 'Bearer ' + writer, 'idempotency-key': key, 'x-forwarded-for': '203.0.113.9'},
    });
    server.emit('request', request, {writeHead(status) { this.status = status; }, end() { resolve(this.status); }});
  });
}

test('principals name a credential role or an OIDC subject and never carry a secret', () => {
  assert.deepEqual(filePrincipal('writer'), {kind: 'file_credential', id: 'writer', label: 'writer credential'});
  assert.deepEqual(oidcPrincipal('sub-1'), {kind: 'oidc', id: 'sub-1', label: 'sub-1'});
  assert.equal(oidcPrincipal('x'.repeat(255)).id.length, 255, 'a full OIDC subject is kept whole');
  assert.equal(oidcPrincipal('x'.repeat(500)).label.length, 200);
});

test('a publication event is built from the principal, subject and address', () => {
  assert.deepEqual(publicationEvent(filePrincipal('writer'), undefined, 'scan', key, {revision: 'a'}), {
    actor: filePrincipal('writer'), action: 'scan.published', subject: {kind: 'scan', id: key}, detail: {revision: 'a'}, address: null,
  });
});

test('each publication kind reaches the store with the writer credential as actor', async () => {
  const events = [];
  const keep = kind => async (_project, id, _report, event) => { events.push(event); return {id}; };
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer}]]),
    store: {insert: keep(), insertInventory: keep(), insertDeployment: keep()},
  });
  const report = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
  assert.equal(await post(server, '/v1/projects/billing/scans', report), 201);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].actor, {kind: 'file_credential', id: 'writer', label: 'writer credential'});
  assert.equal(events[0].action, 'scan.published');
  assert.deepEqual(events[0].subject, {kind: 'scan', id: key});
  assert.deepEqual(events[0].detail, {revision: 'a'.repeat(40)});
  assert.equal(events[0].address, null, 'no address is recorded unless trusted proxies are configured');
  assert.equal(JSON.stringify(events).includes(writer), false, 'the token is never recorded');
});

test('a file credential that publishes is recorded as the writer, for scans, inventories and deployments alike', async () => {
  const events = [];
  const keep = async (_project, id, _report, event) => { events.push(event); return {id}; };
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer}]]),
    store: {insert: keep, insertInventory: keep, insertDeployment: keep},
  });
  const scan = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
  const inventory = {scope: 'production', observedAt: '2026-12-10T00:00:00Z', complete: true, keys: ['PORT'], coveredKeys: ['PORT']};
  const deployment = {version: 1, deploymentId: 'ci-1', revision: 'a'.repeat(40), target: 'billing/production', status: 'succeeded', occurredAt: '2026-12-10T10:00:00Z'};
  for (const [path, body] of [['scans', scan], ['inventory-snapshots', inventory], ['deployments', deployment]]) {
    assert.equal(await post(server, '/v1/projects/billing/' + path, body), 201, path);
  }
  assert.deepEqual(events.map(event => [event.action, event.actor.kind, event.actor.id, event.actor.label]), [
    ['scan.published', 'file_credential', 'writer', 'writer credential'],
    ['inventory.published', 'file_credential', 'writer', 'writer credential'],
    ['deployment.published', 'file_credential', 'writer', 'writer credential'],
  ]);
});

test('the recorded address follows the trusted proxy rules, so a forged header is ignored', async () => {
  const events = [];
  const store = {insert: async (_p, id, _r, event) => { events.push(event); return {id}; }};
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer}]]), store,
    trustedProxies: parseTrustedProxies('10.0.0.0/8'),
  });
  const report = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
  await post(server, '/v1/projects/billing/scans', report, {remoteAddress: '10.0.0.5'});
  await post(server, '/v1/projects/billing/scans', report, {remoteAddress: '198.51.100.7'});
  assert.deepEqual(events.map(event => event.address), ['203.0.113.9', '198.51.100.7']);
});

function patch(server, headers, body = {mode: 'blocking', requireFreshInventory: null}) {
  return new Promise(resolve => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'PATCH', url: '/v1/projects/billing/policy',
      headers: {'content-type': 'application/merge-patch+json', 'if-match': '"0"', ...headers},
    });
    server.emit('request', request, {writeHead(status) { this.status = status; }, end() { resolve(this.status); }});
  });
}

test('a policy edit by a maintainer credential records the changed keys and the previous version', async () => {
  const maintainer = 'm'.repeat(32);
  const events = [];
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer, maintainer}]]),
    store: {
      getPolicy: async () => undefined,
      updatePolicy: async (_project, _version, policy, event) => { events.push(event); return {version: 1, policy}; },
    },
  });
  assert.equal(await patch(server, {authorization: 'Bearer ' + maintainer}), 200);
  assert.deepEqual(events[0], {
    actor: {kind: 'file_credential', id: 'maintainer', label: 'maintainer credential'}, action: 'policy.updated',
    subject: {kind: 'policy', id: 'billing'}, detail: {from: 0, to: 1, changed: ['mode', 'requireFreshInventory']}, address: null,
  });
  assert.equal(JSON.stringify(events).includes(maintainer), false);
});

test('a policy edit from a browser session records the OIDC subject', async () => {
  const events = [];
  const server = application({
    projects: new Map(), store: {
      getPolicy: async () => undefined,
      updatePolicy: async (_project, _version, policy, event) => { events.push(event); return {version: 1, policy}; },
    },
    oidc: {route: async () => false, canEditPolicy: () => true, subject: () => 'subject-42'},
  });
  assert.equal(await patch(server, {cookie: 'session', origin: 'https://x'}), 200);
  assert.deepEqual(events[0].actor, {kind: 'oidc', id: 'subject-42', label: 'subject-42'});
});

test('a rejected policy edit records nothing', async () => {
  const events = [];
  const server = application({
    projects: new Map([['billing', {reader: 'r'.repeat(32), writer, maintainer: 'm'.repeat(32)}]]),
    store: {getPolicy: async () => ({version: 3, policy: {}}), updatePolicy: async (...args) => { events.push(args); return null; }},
  });
  assert.equal(await patch(server, {authorization: 'Bearer ' + 'm'.repeat(32)}), 412, 'stale version');
  assert.equal(await patch(server, {authorization: 'Bearer ' + writer}), 401);
  assert.deepEqual(events, []);
});

import {parseActivityQuery, activityItem} from '../src/server/activity.mjs';

test('activity filters accept the documented parameters and reject anything else', () => {
  const parse = query => parseActivityQuery(new URLSearchParams(query));
  assert.deepEqual(parse(''), {limit: 50, before: null, action: null, actorKind: null, since: null, until: null});
  assert.deepEqual(parse('limit=10&before=42&action=scan.published&actor=oidc&since=2026-01-01&until=2026-02-01T00:00:00Z'), {
    limit: 10, before: '42', action: 'scan.published', actorKind: 'oidc',
    since: '2026-01-01T00:00:00.000Z', until: '2026-02-01T00:00:00.000Z',
  });
  for (const bad of ['limit=0', 'limit=101', 'limit=x', 'before=-1', 'before=1e3', 'action=Scan', "action=a'b", 'actor=a.b', 'since=yesterday',
    'since=2026-02-01&until=2026-01-01', 'since=1800-01-01', 'unknown=1', 'limit=1&limit=2', 'since=9999-01-01']) {
    assert.equal(parse(bad), null, bad);
  }
});

test('an activity item exposes the public fields only', () => {
  const item = activityItem({id: 7n, occurredAt: 'T', actorKind: 'oidc', actorId: 's', actorLabel: 's', action: 'policy.updated',
    subjectKind: 'policy', subjectId: 'p', subjectLabel: null, detail: {from: 0}, address: null, organization_id: 'hidden'});
  assert.deepEqual(item, {id: '7', occurredAt: 'T', actor: {kind: 'oidc', id: 's', label: 's'}, action: 'policy.updated',
    subject: {kind: 'policy', id: 'p'}, detail: {from: 0}});
});

function get(server, path, headers) {
  return new Promise(resolve => {
    server.emit('request', {method: 'GET', url: path, headers}, {
      writeHead(status) { this.status = status; },
      end(data) { resolve({status: this.status, body: JSON.parse(data)}); },
    });
  });
}

test('project activity is readable by maintainers only, with filters passed through', async () => {
  const maintainer = 'm'.repeat(32);
  const reader = 'r'.repeat(32);
  const seen = [];
  const row = {id: 9, occurredAt: '2026-01-01T00:00:00.000Z', actorKind: 'file_credential', actorId: 'writer', actorLabel: 'writer credential',
    action: 'scan.published', subjectKind: 'scan', subjectId: key, subjectLabel: null, detail: {}, address: '203.0.113.9'};
  const server = application({
    projects: new Map([['billing', {reader, writer, maintainer}]]),
    store: {async activity(project, filter) { seen.push([project, filter]); return {items: [row], next: '9'}; }},
    oidc: {route: async () => false, canRead: () => true, canViewActivity: (req) => req.headers.cookie === 'maintainer'},
  });
  const path = '/v1/projects/billing/activity?limit=5&action=scan.published';
  assert.equal((await get(server, path, {authorization: 'Bearer ' + reader})).status, 401);
  assert.equal((await get(server, path, {authorization: 'Bearer ' + writer})).status, 401);
  assert.equal((await get(server, path, {cookie: 'viewer'})).status, 401, 'a viewer session cannot read activity');
  assert.deepEqual(seen, []);
  const fromKey = await get(server, path, {authorization: 'Bearer ' + maintainer});
  assert.equal(fromKey.status, 200);
  assert.deepEqual(fromKey.body.next, '9');
  assert.equal(fromKey.body.items[0].actor.id, 'writer');
  assert.equal(fromKey.body.items[0].address, '203.0.113.9');
  assert.equal((await get(server, path, {cookie: 'maintainer'})).status, 200);
  assert.deepEqual(seen[0], ['billing', {limit: 5, before: null, action: 'scan.published', actorKind: null, since: null, until: null}]);
  assert.equal((await get(server, '/v1/projects/billing/activity?limit=0', {authorization: 'Bearer ' + maintainer})).status, 400);
  assert.equal((await get(server, '/v1/projects/other/activity', {authorization: 'Bearer ' + maintainer})).status, 401);
});
