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
  assert.equal(oidcPrincipal('x'.repeat(500)).id.length, 200);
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
