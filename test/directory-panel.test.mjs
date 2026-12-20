import assert from 'node:assert/strict';
import test from 'node:test';
import {fakeServer, flush, launch, problem} from '../test-support/dom-stub.mjs';
import {readiness} from '../src/server/web/directory.js';

export const ann = {id: 'u1', name: 'Ann Example', email: 'ann@example.test', emailVerified: true, signInEmail: 'ann@example.test', hasPassword: true, identities: []};
const acme = {id: 'o1', address: 'acme', name: 'Acme Sample', role: 'owner'};
const checks = statuses => ({checks: statuses.map((status, index) => ({key: 'K' + index, target: 'a/production', status, evidence: []})), findings: []});

/** A signed-in server with one organization, two workspaces and projects whose reports differ. */
export function signedIn(extra = {}, organizations = [acme]) {
  return fakeServer({
    'GET /v1/auth/methods': {oidc: false, password: true, signup: 'invite'},
    'GET /v1/me': ann,
    'GET /v1/me/sessions': {items: []},
    'GET /v1/me/projects': {items: []},
    'GET /v1/organizations': {items: organizations},
    'GET /v1/organizations/o1/workspaces': {items: [{id: 'w1', name: 'Payments', description: 'Billing services', role: 'owner'}, {id: 'w2', name: 'Platform', description: '', role: 'owner'}]},
    'GET /v1/workspaces/w1/projects': {items: [
      {id: 'ready', name: 'Ledger', description: '', restricted: false}, {id: 'broken', name: 'Billing', description: 'Invoices', restricted: true}]},
    'GET /v1/workspaces/w2/projects': {items: [{id: 'bare', name: 'Gateway', description: '', restricted: false}]},
    'GET /v1/projects/ready/scans': {items: [{id: 's1'}]},
    'GET /v1/projects/ready/scans/s1': checks(['present']),
    'GET /v1/projects/broken/scans': {items: [{id: 's2'}]},
    'GET /v1/projects/broken/scans/s2': checks(['present', 'absent', 'absent', 'unknown']),
    'GET /v1/projects/bare/scans': {items: []},
    ...extra,
  });
}

test('readiness is a shape and a word, and the worst sorts first', () => {
  assert.deepEqual(readiness(null), {state: 'none', rank: 3, label: 'No report yet', shape: '○'});
  assert.equal(readiness(checks(['present'])).label, 'Ready');
  assert.equal(readiness(checks(['present', 'unknown'])).label, 'Unknown 1');
  assert.equal(readiness(checks(['absent', 'unknown', 'absent'])).label, 'Missing 2');
});

test('the directory lists workspaces and projects, the least ready first, each with a shape and a word', async () => {
  const {get} = await launch(signedIn().request, {hash: '#/'});
  await flush();
  assert.equal(get('desk').hidden, false);
  assert.equal(get('reports').hidden, true);
  assert.equal(get('connection').hidden, true);
  const text = get('desk').text();
  assert.match(text, /Acme Sample/);
  assert.match(text, /Payments\s+Owner/);
  assert.ok(text.indexOf('Billing') < text.indexOf('Ledger'), 'the project with missing values is listed first');
  assert.match(text, /Billing[\s\S]*◆\s*Restricted[\s\S]*✕\s*Missing 2/);
  assert.match(text, /Ledger[\s\S]*✓\s*Ready/);
  assert.match(text, /Gateway[\s\S]*○\s*No report yet/);
  assert.equal(get('desk').action(/Billing/).getAttribute('href') ?? get('desk').action(/Billing/).href, '#/project/broken');
});

test('a project whose report cannot be read is shown as having none, and the rest still load', async () => {
  const {get} = await launch(signedIn({'GET /v1/projects/ready/scans': problem(500, 'The server could not complete this request.')}).request, {hash: '#/'});
  await flush();
  assert.match(get('desk').text(), /Ledger[\s\S]*○\s*No report yet/);
  assert.match(get('desk').text(), /Missing 2/);
});

test('the organization in the address is shown, and the last one used is remembered', async () => {
  const other = {id: 'o2', address: 'zeta', name: 'Zeta Sample', role: 'member'};
  const server = signedIn({'GET /v1/organizations/o2/workspaces': {items: []}}, [acme, other]);
  const first = await launch(server.request, {hash: '#/org/zeta'});
  await flush();
  assert.match(first.get('desk').text(), /Zeta Sample/);
  assert.match(first.get('desk').text(), /no workspace you can open/);
  assert.equal(first.storage.get('envsync-organization'), 'zeta');
  const next = await launch(server.request, {hash: '#/', stored: {'envsync-organization': 'zeta'}});
  await flush();
  assert.match(next.get('desk').text(), /Zeta Sample/);
  assert.equal(next.get('desk').all(node => node.tagName === 'nav').length, 1, 'with two organizations they can be chosen');
});

test('a project opens its evidence with the session and no token, under project tabs', async () => {
  const server = signedIn({
    'GET /v1/projects/broken/audit-events': {items: []},
    // The stub's select has no value of its own, so the chosen scan's id is empty.
    'GET /v1/projects/broken/scans/': checks(['absent']),
    'GET /v1/projects/broken/scans/s2': checks(['absent']),
    'GET /v1/projects/broken/scans': {items: [{id: 's2', revision: 'a'.repeat(40), receivedAt: '2026-12-10T00:00:00Z'}]},
  });
  const {get} = await launch(server.request, {hash: '#/project/broken'});
  for (let turn = 0; turn < 5; turn++) await flush();
  assert.equal(get('desk').hidden, true);
  assert.equal(get('reports').hidden, false);
  assert.equal(get('connection').hidden, true);
  assert.equal(get('project-nav').hidden, false);
  assert.deepEqual(get('project-nav').all(node => node.tagName === 'a').map(node => node.text()), ['Evidence', 'Activity', 'Access']);
  assert.equal(get('scope').textContent, 'Connected project / broken');
  assert.equal(server.calls.find(call => call.path === '/v1/projects/broken/scans').options.headers.authorization, undefined);
  assert.equal(get('trace-title').textContent, 'K0');
});

test('a directory that fails to load says so', async () => {
  const {get} = await launch(signedIn({'GET /v1/organizations': problem(500, 'The server could not complete this request.')}).request, {hash: '#/'});
  await flush();
  assert.match(get('desk').text(), /Problem\.\s+The server could not complete/);
});
