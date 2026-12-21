import {cleanup, fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApiError} from '../src/api';
import {SignIn} from '../src/routes/SignIn';
import {fakeServer, problem, withServices} from '../test-support/fake';
import type {Passkeys} from '../src/webauthn';

const digit = (n: number) => screen.getByLabelText('Digit ' + n + ' of 6') as HTMLInputElement;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', {name}));

function setup(routes: Record<string, unknown>, reason?: string) {
  const server = fakeServer(routes);
  const done: unknown[] = [];
  render(withServices(<SignIn reason={reason} onSignedIn={async joined => { done.push(joined ?? 'signed-in'); }} />, {fetch: server.fetch}));
  return {server, done};
}
const secondStep = {'POST /auth/password': {second_step: true, methods: ['authenticator', 'recovery']}};

async function reachSecond() {
  fireEvent.change(screen.getByLabelText('Email address'), {target: {value: 'owner@example.test'}});
  fireEvent.change(screen.getByLabelText('Password'), {target: {value: 'a long enough password'}});
  press('Sign in');
  return screen.findByRole('heading', {level: 2, name: 'Check it is you'});
}

test('a password sign-in that needs a second step shows the code boxes, not a signed-in page', async () => {
  const {done} = setup(secondStep);
  await reachSecond();
  assert.equal(done.length, 0);
  assert.ok(screen.getByRole('group', {name: 'Six-digit code'}));
  assert.ok(document.activeElement === digit(1), 'focus is on box 1');
});

test('a provider redirect that left the second step waiting opens straight on it', () => {
  setup({}, 'second-step');
  assert.ok(screen.getByRole('heading', {level: 2, name: 'Check it is you'}));
});

test('pasting the code sends it at once, and a good one hands over', async () => {
  const {server, done} = setup({...secondStep, 'POST /auth/second': {ok: true}});
  await reachSecond();
  fireEvent.paste(digit(1), {clipboardData: {getData: () => '419273'}});
  await waitFor(() => assert.equal(done.length, 1));
  assert.deepEqual(server.seen.at(-1)?.body, {code: '419273'});
});

test('a wrong code says so, empties the boxes and lets the person try again', async () => {
  setup({...secondStep, 'POST /auth/second': problem(401, 'That code is not valid', 'code')});
  await reachSecond();
  fireEvent.paste(digit(1), {clipboardData: {getData: () => '000000'}});
  assert.match((await screen.findByRole('alert')).textContent ?? '', /That code is not valid/);
  assert.equal(digit(1).value, '');
});

test('a waiting sign-in that has ended returns to the password with the reason', async () => {
  setup({...secondStep, 'POST /auth/second': problem(401, 'Too many wrong codes. Sign in again.', 'expired')});
  await reachSecond();
  fireEvent.paste(digit(1), {clipboardData: {getData: () => '000000'}});
  await screen.findByRole('heading', {level: 2, name: 'Sign in'});
  assert.match(screen.getByRole('alert').textContent ?? '', /Too many wrong codes/);
});

test('a limited second step says how long to wait', async () => {
  setup({...secondStep, 'POST /auth/second': problem(429, 'Too many attempts', 'limited', {'retry-after': '30'})});
  await reachSecond();
  fireEvent.paste(digit(1), {clipboardData: {getData: () => '000000'}});
  assert.match((await screen.findByRole('alert')).textContent ?? '', /Try again in 30 seconds/);
});

test('a recovery code can be used instead, and the count left reaches the sign-in', async () => {
  const {server, done} = setup({...secondStep, 'POST /auth/second': {ok: true, recovery: {left: 2, low: true}}});
  await reachSecond();
  press(/use a recovery code/);
  fireEvent.change(screen.getByLabelText('Recovery code'), {target: {value: ' abcd-1234 '}});
  press('Use recovery code');
  await waitFor(() => assert.equal(done.length, 1));
  assert.deepEqual(server.seen.at(-1)?.body, {recovery: 'abcd-1234'});
  assert.equal((done[0] as {recoveryLeft: number}).recoveryLeft, 2);
});

test('the sign-in is carried through the second step: a joined organization is passed on', async () => {
  const {done} = setup({...secondStep, 'POST /auth/second': {ok: true, organization: {address: 'acme', name: 'Acme Sample'}}});
  await reachSecond();
  fireEvent.paste(digit(1), {clipboardData: {getData: () => '419273'}});
  await waitFor(() => assert.equal(done.length, 1));
  assert.equal((done[0] as {address: string}).address, 'acme');
});

const passkeyReply = {second_step: true, methods: ['authenticator', 'passkey', 'recovery']};
const fakePasskeys = (overrides: Partial<Passkeys> = {}): Passkeys => ({supported: true, create: async () => ({}), get: async () => ({id: 'cred', response: {}}), ...overrides});
function setupPasskeys(routes: Record<string, unknown>, passkeys: Passkeys = fakePasskeys()) {
  const server = fakeServer(routes);
  const done: unknown[] = [];
  render(withServices(<SignIn reason="second-step" onSignedIn={async joined => { done.push(joined ?? 'signed-in'); }} />, {fetch: server.fetch, passkeys}));
  return {server, done};
}

test('a passkey button signs in with the browser answer to the server challenge', async () => {
  const seen: unknown[] = [];
  const {server, done} = setupPasskeys({
    'GET /v1/auth/second': {methods: ['authenticator', 'passkey', 'recovery']},
    'POST /auth/second/passkey': {challenge: 'ch'},
    'POST /auth/second': {ok: true},
  }, fakePasskeys({get: async options => { seen.push(options); return {id: 'cred', response: {signature: 's'}}; }}));
  fireEvent.click(await screen.findByRole('button', {name: 'Use a passkey'}));
  await waitFor(() => assert.equal(done.length, 1));
  assert.deepEqual(seen, [{challenge: 'ch'}]);
  assert.deepEqual(server.seen.at(-1)?.body, {passkey: {id: 'cred', response: {signature: 's'}}});
  assert.ok(screen.getByRole('group', {name: 'Six-digit code'}), 'the code boxes stay for those who prefer them');
});

test('a person with only a passkey sees the passkey button and a recovery link, and no code boxes', async () => {
  setupPasskeys({'GET /v1/auth/second': {methods: ['passkey', 'recovery']}});
  const button = await screen.findByRole('button', {name: 'Use a passkey'});
  await waitFor(() => assert.equal(screen.queryByRole('group', {name: 'Six-digit code'}), null));
  assert.ok(document.activeElement === button, 'focus is on the button');
  fireEvent.click(screen.getByRole('button', {name: 'I lost my passkey: use a recovery code'}));
  assert.ok(screen.getByLabelText('Recovery code'));
  assert.ok(screen.getByRole('button', {name: 'Use a passkey'}));
});

test('a passkey the browser cancelled says so and keeps the sign-in waiting, and an expired wait goes back to the password', async () => {
  setupPasskeys({'GET /v1/auth/second': {methods: ['passkey', 'recovery']}, 'POST /auth/second/passkey': {challenge: 'ch'}},
    fakePasskeys({get: async () => { throw new ApiError(400, 'passkey_cancelled', 'The passkey was not used. Try again.'); }}));
  fireEvent.click(await screen.findByRole('button', {name: 'Use a passkey'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /not used/);
  assert.ok(screen.getByRole('button', {name: 'Use a passkey'}), 'it can be tried again');
  cleanup();
  setupPasskeys({'GET /v1/auth/second': {methods: ['passkey', 'recovery']}, 'POST /auth/second/passkey': problem(401, 'This sign-in has expired. Sign in again.', 'expired')});
  fireEvent.click(await screen.findByRole('button', {name: 'Use a passkey'}));
  await screen.findByRole('heading', {level: 2, name: 'Sign in'});
  assert.match(screen.getByRole('alert').textContent ?? '', /expired/);
});

test('a browser without passkeys says so and keeps the other ways in', async () => {
  setupPasskeys({'GET /v1/auth/second': {methods: ['authenticator', 'passkey', 'recovery']}}, fakePasskeys({supported: false}));
  assert.match((await screen.findByRole('status')).textContent ?? '', /This browser cannot use passkeys/);
  assert.equal(screen.queryByRole('button', {name: 'Use a passkey'}), null);
  assert.ok(screen.getByRole('group', {name: 'Six-digit code'}));
});

test('the passkey button under the code form sits in its own row with a gap, not flush under the primary button', async () => {
  setupPasskeys({'GET /v1/auth/second': {methods: ['authenticator', 'passkey', 'recovery']}});
  const button = await screen.findByRole('button', {name: 'Use a passkey'});
  assert.match(button.parentElement?.className ?? '', /\bpasskey-alt\b/);
  const css = await (await import('node:fs/promises')).readFile('web/src/styles/pages.css', 'utf8');
  assert.match(css, /\.passkey-alt \{[^}]*margin-top: 14px;/);
});
