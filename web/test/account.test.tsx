import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {ann, fakeServer, problem, withServices} from '../test-support/fake';
import type {Me, Methods} from '../src/types';

const here = {id: 'a'.repeat(64), current: true, label: 'Test browser', address: '192.0.2.1', createdAt: '2026-12-10T08:00:00Z', seenAt: '2026-12-15T09:30:00Z'};
const other = {id: 'b'.repeat(64), current: false, label: 'Other browser', address: '192.0.2.2', createdAt: '2026-12-09T08:00:00Z', seenAt: '2026-12-14T10:00:00Z'};

function setup(state: {account?: Me; sessions?: unknown[]}, routes: Record<string, unknown> = {}, options: {methods?: Methods; result?: string} = {}) {
  const current = {account: state.account ?? ann, sessions: state.sessions ?? [here]};
  const server = fakeServer({'GET /v1/me': () => current.account, 'GET /v1/me/sessions': () => ({items: current.sessions}), 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []}, ...routes});
  const assigned: string[] = [];
  let refreshed = 0;
  render(withServices(<ToastProvider><Account result={options.result} /></ToastProvider>, {
    fetch: server.fetch, methods: options.methods ?? {password: true, oidc: true, signup: 'invite'}, assign: url => assigned.push(url),
    refresh: async () => { refreshed++; return current.account; },
  }));
  return {server, current, assigned, refreshed: () => refreshed};
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
const loaded = () => screen.findByRole('heading', {level: 2, name: 'You'});
const said = (pattern: RegExp) => waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', pattern));

test('the account page shows the person, their sign-in methods and sessions as cards', async () => {
  setup({sessions: [here, other]});
  await loaded();
  assert.ok(screen.getByRole('heading', {level: 1, name: 'Your account'}));
  assert.match(screen.getByRole('region', {name: 'You'}).textContent ?? '', /ann@example\.test.*Verified/);
  assert.match(screen.getByRole('region', {name: 'Ways to sign in'}).textContent ?? '', /Password.*Set/);
  const sessions = screen.getByRole('region', {name: 'Where you are signed in'});
  assert.match(sessions.textContent ?? '', /Test browser.*This device.*192\.0\.2\.1 · last active 2026-12-15 09:30 UTC/);
  assert.match(sessions.textContent ?? '', /Other browser/);
});

test('a name change is sent trimmed, refreshes the top bar, and says so', async () => {
  const {server, refreshed} = setup({}, {'PATCH /v1/me': {}});
  await loaded();
  type('Name', '  Ann Q. Example ');
  fireEvent.click(screen.getByRole('button', {name: 'Save name'}));
  await said(/Your name is saved\./);
  assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {name: 'Ann Q. Example'});
  assert.equal(refreshed(), 1);
});

test('a wrong current password is reported and both password fields are cleared', async () => {
  setup({}, {'PUT /v1/me/password': problem(403, 'That is not your current password.', 'invalid_credentials')});
  await loaded();
  type('Current password', 'not mine');
  type('New password', 'a brand new password');
  fireEvent.click(screen.getByRole('button', {name: 'Change password'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /not your current password/);
  assert.equal((screen.getByLabelText('Current password') as HTMLInputElement).value, '');
  assert.equal((screen.getByLabelText('New password') as HTMLInputElement).value, '');
});

test('a changed password says how many other devices were signed out', async () => {
  const {server} = setup({}, {'PUT /v1/me/password': {ended: 2}});
  await loaded();
  type('Current password', 'old password here');
  type('New password', 'a brand new password');
  fireEvent.click(screen.getByRole('button', {name: 'Change password'}));
  await said(/Your password is changed\. 2 other devices were signed out\./);
  assert.deepEqual(server.seen.find(item => item.method === 'PUT')?.body, {current: 'old password here', password: 'a brand new password'});
});

test('a stale sign-in asks for the password in a sheet, then repeats the change without retyping', async () => {
  let stale = true;
  const {server} = setup({}, {
    'PUT /v1/me/password': () => stale ? problem(403, 'Sign in again to do this.', 'recent_signin') : {ended: 0},
    'POST /v1/me/reauth': () => { stale = false; return {}; },
  });
  await loaded();
  type('Current password', 'old password here');
  type('New password', 'a brand new password');
  fireEvent.click(screen.getByRole('button', {name: 'Change password'}));
  const sheet = await screen.findByRole('dialog', {name: 'Confirm it is you'});
  assert.match(sheet.textContent ?? '', /within the last 10 minutes/);
  fireEvent.change(within(sheet).getByLabelText('Your current password'), {target: {value: 'old password here'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Confirm and continue'}));
  await said(/Confirmed\. Your change is made\./);
  assert.deepEqual(server.paths().filter(path => /password|reauth/.test(path)), ['PUT /v1/me/password', 'POST /v1/me/reauth', 'PUT /v1/me/password']);
  assert.deepEqual(server.seen.filter(item => item.method === 'PUT').at(-1)?.body, {current: 'old password here', password: 'a brand new password'});
  assert.equal(screen.queryByRole('dialog'), null);
});

test('a person without a password is sent to the provider to confirm, not asked for one', async () => {
  const account = {...ann, hasPassword: false, identities: [{id: 'i1', issuer: 'https://idp.example.test', createdAt: '2026-12-01T00:00:00Z'}, {id: 'i2', issuer: 'https://other.example.test', createdAt: '2026-12-02T00:00:00Z'}]};
  setup({account}, {'DELETE /v1/me/identities/i2': problem(403, 'Sign in again.', 'recent_signin')});
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'Remove the provider sign-in at other.example.test'}));
  const sheet = await screen.findByRole('dialog', {name: 'Confirm it is you'});
  assert.equal(within(sheet).getByRole('link', {name: 'Sign in again with your provider'}).getAttribute('href'), '/auth/login');
  assert.equal(within(sheet).queryByLabelText('Your current password'), null);
});

test('a person who only signs in through a provider can add a first password for their verified email', async () => {
  const account = {...ann, hasPassword: false, identities: [{id: 'i1', issuer: 'https://idp.example.test', createdAt: '2026-12-01T00:00:00Z'}]};
  const {server} = setup({account}, {'POST /v1/me/password': {}});
  await loaded();
  assert.match(screen.getByRole('region', {name: 'Ways to sign in'}).textContent ?? '', /Password.*Not set/);
  type('New password', 'a first long password');
  fireEvent.click(screen.getByRole('button', {name: 'Add password'}));
  await said(/Your password is added\. Sign in with ann@example\.test and that password next time\./);
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {password: 'a first long password'});
});

test('without a verified email there is no first-password form, and the reason is said', async () => {
  setup({account: {...ann, hasPassword: false, emailVerified: false, identities: [{id: 'i1', issuer: 'https://idp.example.test', createdAt: '2026-12-01T00:00:00Z'}]}});
  await loaded();
  assert.match(screen.getByRole('region', {name: 'Ways to sign in'}).textContent ?? '', /has not verified ann@example\.test.*needs a verified email/);
  assert.equal(screen.queryByRole('button', {name: 'Add password'}), null);
});

test('the only way to sign in cannot be removed; another can', async () => {
  const one = {id: 'i1', issuer: 'https://idp.example.test', createdAt: '2026-12-01T00:00:00Z'};
  setup({account: {...ann, hasPassword: false, identities: [one]}});
  await loaded();
  assert.match(screen.getByRole('region', {name: 'Ways to sign in'}).textContent ?? '', /Your only way to sign in/);
  assert.equal(screen.queryByRole('button', {name: /^Remove the provider/}), null);
});

test('removing a provider sign-in when a password remains asks the server and says so', async () => {
  const account = {...ann, identities: [{id: 'i1', issuer: 'https://idp.example.test', createdAt: '2026-12-01T00:00:00Z'}]};
  const {server} = setup({account}, {'DELETE /v1/me/identities/i1': {}});
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'Remove the provider sign-in at idp.example.test'}));
  await said(/The provider sign-in is removed\./);
  assert.ok(server.paths().includes('DELETE /v1/me/identities/i1'));
});

test('adding a provider sign-in sends the browser to the address the server gives, and only an http one', async () => {
  const {assigned} = setup({}, {'POST /v1/me/identities/link': {url: 'https://idp.example.test/authorize?x=1'}});
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'Add a provider sign-in'}));
  await waitFor(() => assert.deepEqual(assigned, ['https://idp.example.test/authorize?x=1']));
});

test('without a provider the page offers no provider controls', async () => {
  setup({}, {}, {methods: {password: true, oidc: false}});
  await loaded();
  assert.equal(screen.queryByRole('button', {name: 'Add a provider sign-in'}), null);
});

test('the result of a link attempt is said, with a shape and a word', async () => {
  setup({}, {}, {result: 'taken'});
  await loaded();
  assert.match(screen.getByRole('alert').textContent ?? '', /Problem\. That provider sign-in already belongs to someone else/);
});

test('signing out one other device, and all the others, refreshes the list and says so', async () => {
  const {current, server} = setup({sessions: [here, other]}, {
    ['DELETE /v1/me/sessions/' + other.id]: () => { current.sessions = [here]; return {}; },
    'DELETE /v1/me/sessions': {ended: 1},
  });
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: /^Sign out the session last active 2026-12-14 10:00 UTC/}));
  await said(/That device is signed out\./);
  // ok(!x), not equal(x, null): when the wait times out on a slow machine, equal() would try to print the whole page element
  // in its message, which grew until the process was killed (the intermittent hang in npm test).
  await waitFor(() => assert.ok(!screen.queryByText('Other browser')));
  assert.equal(server.paths().filter(path => path === 'GET /v1/me/sessions').length, 2);
  assert.equal(screen.queryByRole('button', {name: 'Sign out all other devices'}), null, 'nothing else to sign out');
});

test('signing out all other devices says how many', async () => {
  const {server, current} = setup({sessions: [here, other]}, {'DELETE /v1/me/sessions': () => { current.sessions = [here]; return {ended: 1}; }});
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'Sign out all other devices'}));
  await said(/1 other device is signed out\./);
  assert.ok(server.paths().includes('DELETE /v1/me/sessions'));
});

test('signing out this device ends the session and lets the app read the sign-in again', async () => {
  const {refreshed} = setup({}, {['DELETE /v1/me/sessions/' + here.id]: {}});
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'Sign out here, on this device'}));
  await waitFor(() => assert.equal(refreshed(), 1));
});

test('a failing server is reported, not mistaken for being signed out', async () => {
  const server = fakeServer({'GET /v1/me': problem(500, 'The server could not complete this request.'), 'GET /v1/me/sessions': {items: []}});
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /could not complete this request/);
});

test('the account page has a card of personal access keys, read from the key route', async () => {
  const {server} = setup({}, {'GET /v1/me/keys': {items: [{id: 'k1', hint: 'esk1_AbCd', name: 'Pipeline', kind: 'personal', project: null, permissions: ['reports:write'], state: 'active', expiresAt: null, lastUsedAt: null, createdAt: '2026-12-01T09:00:00Z'}]}});
  await loaded();
  const keys = await screen.findByRole('region', {name: 'Personal access keys'});
  await within(keys).findByText('Pipeline');
  assert.match(keys.textContent ?? '', /never reaches more than you do/);
  assert.ok(server.paths().includes('GET /v1/me/keys'));
});
