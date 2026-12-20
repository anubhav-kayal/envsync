import assert from 'node:assert/strict';
import test from 'node:test';
import {fakeServer, flush, launch, problem} from '../test-support/dom-stub.mjs';
import {signedIn} from '../test-support/signed-in-page.mjs';

const code = 'join-ABCD-EFGH-JKMN-PQRS';
const offer = {organization: 'Acme Sample', role: 'member', workspace: 'Payments', workspaceRole: 'consumer', expiresAt: '2026-12-30T10:00:00Z'};
const preview = answer => ({'POST /v1/invitations/preview': answer});
const wait = async () => { for (let turn = 0; turn < 4; turn++) await flush(); };
const signedOut = (extra = {}, methods = {oidc: true, password: true, signup: 'invite'}) => fakeServer({
  'GET /v1/auth/methods': methods,
  'GET /v1/me': problem(401, 'Sign in to continue', 'signin'),
  ...extra,
});

test('anyone sees what an invitation offers, and a signed-out visitor is asked to sign in or make an account', async () => {
  const server = signedOut(preview(offer));
  const {get} = await launch(server.request, {hash: '#/join/' + code});
  await wait();
  assert.equal(get('join').hidden, false);
  assert.equal(get('intro').hidden, true);
  assert.equal(get('reports').hidden, true);
  assert.equal(get('sign-in').hidden, false);
  assert.match(get('join').text().replace(/\s+([,.])/g, '$1').replace(/\s+/g, ' '), /invited to join Acme Sample as member, in the workspace Payments as consumer\./);
  assert.match(get('join').text(), /ends 2026-12-30 10:00 UTC/);
  assert.match(get('join').text(), /Sign in or create an account to join/);
  assert.deepEqual(server.calls.find(call => call.path === '/v1/invitations/preview').body, {code});
});

test('a code that cannot be used says one thing whatever the reason, and a malformed one is not sent', async () => {
  const {get} = await launch(signedOut(preview(problem(404, 'Resource not found', 'not_found'))).request, {hash: '#/join/' + code});
  await wait();
  assert.match(get('join').text(), /Problem\.\s+This invitation cannot be used/);
  const server = signedOut(preview(offer));
  const bad = await launch(server.request, {hash: '#/join/not-a-code'});
  await wait();
  assert.match(bad.get('join').text(), /cannot be used/);
  assert.equal(server.calls.some(call => call.path === '/v1/invitations/preview'), false);
});

test('a signed-out visitor registers with the invitation instead of a setup code, and lands in the organization', async () => {
  let me = problem(401, 'Sign in to continue', 'signin');
  const server = signedOut({
    ...preview(offer),
    'GET /v1/me': () => me,
    'POST /auth/register': () => { me = Response.json({id: 'u2', name: 'Bob Sample', email: 'bob@example.test', hasPassword: true, identities: []}); return {ok: true, organization: {id: 'o1', address: 'acme', name: 'Acme Sample', role: 'member'}}; },
    'GET /v1/organizations': {items: []},
  });
  const {get, location} = await launch(server.request, {hash: '#/join/' + code});
  await wait();
  get('sign-in').action(/Create an account with this invitation/).trigger('click');
  const form = get('sign-in').find(node => node.tagName === 'form');
  assert.throws(() => form.field('code'), 'there is no setup code to type');
  for (const [name, value] of Object.entries({name: 'Bob', email: 'bob@example.test', password: 'a long password here'})) form.field(name).value = value;
  form.trigger('submit');
  await wait();
  assert.deepEqual(server.calls.find(call => call.path === '/auth/register').body, {name: 'Bob', email: 'bob@example.test', password: 'a long password here', invitation: code});
  assert.equal(location.hash, '#/org/acme');
  assert.match(get('desk').text(), /Done\.\s+You joined the organization Acme Sample/);
});

test('the provider sign-in starts on the server with the invitation and the page to come back to, never in a link', async () => {
  const server = signedOut({...preview(offer), 'POST /auth/oidc/start': {url: 'https://login.example.test/auth?state=x'}});
  const {get} = await launch(server.request, {hash: '#/join/' + code});
  await wait();
  const provider = get('sign-in').action(/Sign in with your provider/);
  assert.equal(provider.tagName, 'button', 'a button, so the code is not in the address of a link');
  provider.trigger('click');
  await wait();
  assert.deepEqual(server.calls.find(call => call.path === '/auth/oidc/start').body, {invitation: code, returnTo: '#/join/' + code});
});

test('a signed-in person accepts, and is taken to the organization with a word about it', async () => {
  const server = signedIn({
    ...preview(offer),
    'POST /v1/invitations/accept': {joined: true, organization: {id: 'o1', address: 'acme', name: 'Acme Sample', role: 'member'}},
  });
  const {get, location} = await launch(server.request, {hash: '#/join/' + code});
  await wait();
  assert.equal(get('entry').hidden, true);
  get('join').action(/Join Acme Sample/).trigger('click');
  await wait();
  assert.deepEqual(server.calls.find(call => call.path === '/v1/invitations/accept').body, {code});
  assert.equal(location.hash, '#/org/acme');
  assert.match(get('desk').text(), /Done\.\s+You joined the organization Acme Sample/);
});

test('someone already in the organization is told their role stays, and a refused code can be tried again', async () => {
  const already = signedIn({...preview(offer), 'POST /v1/invitations/accept': {joined: false, organization: {id: 'o1', address: 'acme', name: 'Acme Sample', role: 'owner'}}});
  const first = await launch(already.request, {hash: '#/join/' + code});
  await wait();
  first.get('join').action(/Join Acme Sample/).trigger('click');
  await wait();
  assert.match(first.get('desk').text(), /Note\.\s+You are in Acme Sample already/);
  const refused = signedIn({...preview(offer), 'POST /v1/invitations/accept': problem(404, 'Resource not found', 'not_found')});
  const second = await launch(refused.request, {hash: '#/join/' + code});
  await wait();
  const button = second.get('join').action(/Join Acme Sample/);
  button.trigger('click');
  await wait();
  assert.match(second.get('join').text(), /cannot be used/);
  assert.equal(button.disabled, false);
});

test('after leaving the invitation page for the sign-in page, the provider sign-in still starts on the server and no link carries the code', async () => {
  const server = signedOut({...preview(offer), 'POST /auth/oidc/start': {url: 'https://login.example.test/auth?state=x'}});
  const {get, location} = await launch(server.request, {hash: '#/join/' + code});
  await wait();
  location.hash = '#/sign-in';
  await wait();
  get('sign-in').action(/I forgot my password/).trigger('click');
  await wait();
  get('sign-in').action(/Back to sign in/).trigger('click');
  await wait();
  const provider = get('sign-in').action(/Sign in with your provider/);
  assert.equal(provider.tagName, 'button', 'not a link whose address would hold the code');
  assert.ok(!get('sign-in').all(node => node.tagName === 'a').some(node => String(node.href ?? '').includes(code)));
  provider.trigger('click');
  await wait();
  assert.deepEqual(server.calls.find(call => call.path === '/auth/oidc/start').body, {invitation: code, returnTo: '#/join/' + code});
});
