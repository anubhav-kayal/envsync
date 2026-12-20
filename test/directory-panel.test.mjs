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
  assert.doesNotMatch(text, /\b(false|undefined|null)\b/, 'a part that is absent leaves no word behind');
  assert.equal(get('sample').hidden, true, 'the signed-out sample button is not offered to a signed-in person');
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

const alone = extra => signedIn({'GET /v1/organizations': {items: []}, ...extra});
const fill = async (form, values) => {
  for (const [name, value] of Object.entries(values)) form.field(name).value = value;
  form.trigger('submit');
  await flush();
};
const formWith = (get, name) => get('desk').all(node => node.tagName === 'form').find(form => form.find(node => node.name === name));

test('a person with no organization is offered to start one or join one, and starting one opens it', async () => {
  const made = {id: 'o9', address: 'new-co', name: 'New Co', role: 'owner'};
  const server = alone({'POST /v1/organizations': () => made});
  const {get, location} = await launch(server.request, {hash: '#/'});
  await flush();
  assert.match(get('desk').text(), /Start or join[\s\S]*Start an organization[\s\S]*Join with an invitation/);
  await fill(formWith(get, 'name'), {name: '  New Co '});
  assert.deepEqual(server.calls.find(call => call.method === 'POST').body, {name: 'New Co'});
  assert.equal(location.hash, '#/org/new-co');
});

test('a pasted invitation link is reduced to its code, and a bad one gets one plain sentence', async () => {
  let refuse = false;
  const server = alone({'POST /v1/invitations/accept': () => refuse ? problem(404, 'Resource not found', 'not_found') : {joined: true, organization: {address: 'acme'}}});
  const {get, location} = await launch(server.request, {hash: '#/'});
  await flush();
  const form = formWith(get, 'code');
  refuse = true;
  await fill(form, {code: 'join-ABCD-EFGH-JKMN-PQRS'});
  assert.match(get('desk').text(), /Problem\.\s+That invitation cannot be used/);
  assert.equal(form.field('code').value, '', 'a rejected code is not left in the field');
  refuse = false;
  await fill(form, {code: 'https://envsync.example.test/#/join/join-ABCD-EFGH-JKMN-PQRS'});
  assert.equal(server.calls.filter(call => call.method === 'POST').at(-1).body.code, 'join-ABCD-EFGH-JKMN-PQRS');
  assert.equal(location.hash, '#/org/acme');
});

test('only those who may add see the forms to add a workspace and a project', async () => {
  const viewer = signedIn({'GET /v1/organizations': {items: [{...acme, role: 'member'}]},
    'GET /v1/organizations/o1/workspaces': {items: [{id: 'w1', name: 'Payments', description: '', role: 'consumer'}]}});
  const shown = await launch(viewer.request, {hash: '#/'});
  await flush();
  assert.equal(shown.get('desk').all(node => node.tagName === 'form').length, 0);
  const owner = signedIn({'POST /v1/workspaces/w1/projects': () => ({id: 'made'}), 'POST /v1/organizations/o1/workspaces': () => ({id: 'w3'})});
  const page = await launch(owner.request, {hash: '#/'});
  await flush();
  await fill(formWith(page.get, 'workspace'), {workspace: 'Data', description: ' Pipelines '});
  assert.deepEqual(owner.calls.find(call => call.path === '/v1/organizations/o1/workspaces' && call.method === 'POST').body, {name: 'Data', description: 'Pipelines'});
  await fill(formWith(page.get, 'project'), {project: 'Reports'});
  assert.equal(page.location.hash, '#/project/made');
});

test('a provider sign-in that joined an organization is told once, and the query is removed', async () => {
  const {get, location} = await launch(signedIn().request, {hash: '#/', search: '?joined=acme'});
  await flush();
  assert.match(get('desk').text(), /Done\.\s+You joined the organization acme/);
  assert.equal(location.search, '');
  const bad = await launch(signedIn().request, {hash: '#/', search: '?invitation=invalid'});
  await flush();
  assert.match(bad.get('desk').text(), /Problem\.\s+That invitation could not be used/);
});
