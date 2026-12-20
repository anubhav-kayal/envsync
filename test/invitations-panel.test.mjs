import assert from 'node:assert/strict';
import test from 'node:test';
import {flush, launch, problem} from '../test-support/dom-stub.mjs';
import {acme, signedIn} from '../test-support/signed-in-page.mjs';

const workspaces = {items: [{id: 'w1', name: 'Payments', description: '', role: 'owner'}]};
const old = {id: 'i1', role: 'member', workspaceId: 'w1', workspaceRole: 'consumer', uses: 1, maxUses: 3, expiresAt: '2026-12-30T10:00:00Z', createdAt: '2026-12-20T09:00:00Z', createdByName: 'Ann Example', status: 'open'};
const spent = {...old, id: 'i2', workspaceId: null, workspaceRole: null, uses: 1, maxUses: 1, status: 'used'};
const page = (extra = {}, org = acme) => signedIn({
  'GET /v1/organizations': {items: [org]},
  'GET /v1/organizations/o1/members': {items: []},
  'GET /v1/organizations/o1/workspaces': workspaces,
  'GET /v1/organizations/o1/invitations': {items: [old, spent]},
  ...extra,
});
const open = async server => {
  const shown = await launch(server.request, {hash: '#/org/acme/people'});
  await flush();
  return shown;
};
const maker = get => get('desk').all(node => node.tagName === 'form').find(form => form.find(node => node.name === 'uses'));

test('invitations are listed with a shape and a word for their state, their uses and their end', async () => {
  const {get} = await open(page());
  const text = get('desk').text();
  assert.match(text, /Member\s+·\s+Payments as consumer[\s\S]*1 of 3 used · until 2026-12-30 10:00 UTC · made by Ann Example[\s\S]*✓\s*Open/);
  assert.match(text, /Member\s+·\s+no workspace[\s\S]*◆\s*Used up/);
  assert.equal(get('desk').all(node => node.getAttribute('aria-label')?.startsWith('Revoke')).length, 1, 'only an open invitation can be revoked');
});

test('making an invitation sends the choices and shows the link once', async () => {
  const server = page({'POST /v1/organizations/o1/invitations': () => ({...old, id: 'i3', code: 'join-AAAA-BBBB-CCCC-DDDD', link: 'https://envsync.example.test/#/join/join-AAAA-BBBB-CCCC-DDDD'})});
  const {get} = await open(server);
  const form = maker(get);
  // A real select starts on its first option; the stub's starts empty, so every choice is made here.
  form.field('role').value = 'member';
  form.field('uses').value = '5';
  form.field('hours').value = '24';
  form.field('workspace').value = 'w1';
  form.field('workspaceRole').value = 'viewer';
  form.trigger('submit');
  await flush();
  await flush();
  assert.deepEqual(server.calls.find(call => call.method === 'POST').body, {role: 'member', maxUses: 5, expiresInHours: 24, workspaceId: 'w1', workspaceRole: 'viewer'});
  assert.equal(get('desk').field('link').value, 'https://envsync.example.test/#/join/join-AAAA-BBBB-CCCC-DDDD');
  assert.match(get('desk').text(), /not shown again/);
});

test('only the owner may invite administrators, and a workspace goes only with a member', async () => {
  const admin = await open(page({}, {...acme, role: 'administrator'}));
  assert.deepEqual(maker(admin.get).field('role').children.map(node => node.value), ['member']);
  const server = page({'POST /v1/organizations/o1/invitations': () => ({...old, link: 'x'})});
  const {get} = await open(server);
  const form = maker(get);
  assert.deepEqual(form.field('role').children.map(node => node.value), ['member', 'administrator']);
  form.field('role').value = 'administrator';
  form.field('hours').value = '168';
  form.field('workspace').value = 'w1';
  form.trigger('submit');
  await flush();
  assert.deepEqual(server.calls.find(call => call.method === 'POST').body, {role: 'administrator', maxUses: 1, expiresInHours: 168});
});

test('revoking an invitation reloads the list, and a failure is said in words', async () => {
  const server = page({'DELETE /v1/organizations/o1/invitations/i1': {ok: true}});
  const {get} = await open(server);
  get('desk').find(node => node.getAttribute('aria-label')?.startsWith('Revoke')).trigger('click');
  await flush();
  await flush();
  assert.match(get('desk').text(), /Done\.\s+The invitation is revoked/);
  const failing = page({'DELETE /v1/organizations/o1/invitations/i1': problem(403, 'You do not have permission to do this', 'forbidden')});
  const next = await open(failing);
  next.get('desk').find(node => node.getAttribute('aria-label')?.startsWith('Revoke')).trigger('click');
  await flush();
  assert.match(next.get('desk').text(), /Problem\.\s+You do not have permission/);
});

test('an ordinary member is shown no invitations and asks for none', async () => {
  const server = page({}, {...acme, role: 'member'});
  const {get} = await open(server);
  assert.equal(server.calls.some(call => call.path.endsWith('/invitations')), false);
  assert.doesNotMatch(get('desk').text(), /Make an invitation/);
});
