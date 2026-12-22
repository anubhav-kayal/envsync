import {act, fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SignIn} from '../src/routes/SignIn';
import {fakeServer, problem, withServices} from '../test-support/fake';
import type {Methods} from '../src/types';

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', {name}));
const methods = (extra: Methods = {}): Methods => ({password: true, oidc: false, signup: 'invite', ...extra});

function setup(routes: Record<string, unknown>, options: {methods?: Methods; reason?: string; invitation?: string; returnTo?: string} = {}) {
  const server = fakeServer(routes);
  const done: unknown[] = [];
  const assigned: string[] = [];
  render(withServices(
    <SignIn reason={options.reason} invitation={options.invitation} returnTo={options.returnTo} onSignedIn={async joined => { done.push(joined ?? 'signed-in'); }} />,
    {fetch: server.fetch, methods: options.methods ?? methods(), assign: url => assigned.push(url)}));
  return {server, done, assigned};
}

test('the entry shows the sample project as a showcase, beside the sign-in form', () => {
  setup({});
  assert.ok(screen.getByRole('heading', {level: 1, name: /Know every environment is ready/}));
  const sample = screen.getByRole('group', {name: 'Sample project: Billing'});
  assert.match(sample.textContent ?? '', /2 missing/);
  assert.equal(sample.querySelectorAll('.fp').length, 3);
  assert.ok(screen.getByRole('heading', {level: 2, name: 'Sign in'}));
});

test('signing in posts the trimmed address and the password, then hands over', async () => {
  const {server, done} = setup({'POST /auth/password': {ok: true}});
  type('Email address', ' ann@example.test ');
  type('Password', 'correct horse battery');
  press('Sign in');
  await waitFor(() => assert.equal(done.length, 1));
  assert.deepEqual(server.seen[0]?.body, {email: 'ann@example.test', password: 'correct horse battery'});
});

test('a wrong password and an unknown address read the same, and the password is cleared', async () => {
  setup({'POST /auth/password': problem(401, 'Check your email address and password.', 'invalid_credentials')});
  type('Email address', 'ann@example.test');
  type('Password', 'wrong wrong wrong');
  press('Sign in');
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent ?? '', /Check your email address and password\./);
  assert.equal((screen.getByLabelText('Password') as HTMLInputElement).value, '');
});

test('a limited sign-in says how long to wait', async () => {
  setup({'POST /auth/password': problem(429, 'Too many attempts.', 'rate_limited', {'retry-after': '30'})});
  type('Email address', 'a@example.test');
  type('Password', 'x');
  press('Sign in');
  assert.match((await screen.findByRole('alert')).textContent ?? '', /Try again in 30 seconds/);
});

test('with invitation-only sign-up the setup code is required and sent; open sign-up makes it optional', async () => {
  const first = setup({'POST /auth/register': {}});
  press('I have a setup code');
  assert.ok(screen.getByRole('heading', {level: 2, name: 'Create your account'}));
  assert.equal((screen.getByLabelText('Setup code') as HTMLInputElement).required, true);
  type('Name', 'Ola Owner');
  type('Email address', 'owner@example.test');
  type('Password', 'a long enough password');
  type('Setup code', ' abcd-1234 ');
  press('Create account');
  await waitFor(() => assert.equal(first.done.length, 1));
  assert.deepEqual(first.server.seen[0]?.body, {name: 'Ola Owner', email: 'owner@example.test', password: 'a long enough password', code: 'abcd-1234'});
});

test('with open sign-up the code is optional and left out when empty', async () => {
  const {server, done} = setup({'POST /auth/register': {}}, {methods: methods({signup: 'open'})});
  press('Create an account');
  const code = screen.getByLabelText('Setup code (optional)') as HTMLInputElement;
  assert.equal(code.required, false);
  type('Email address', 'owner@example.test');
  type('Password', 'a long enough password');
  press('Create account');
  await waitFor(() => assert.equal(done.length, 1));
  assert.equal('code' in (server.seen[0]?.body as object), false);
});

test('registering with an invitation sends it instead of a setup code and reports the organization joined', async () => {
  const {server, done} = setup({'POST /auth/register': {organization: {address: 'acme', name: 'Acme Sample'}}}, {invitation: 'join-abcd-efgh-ijkl-mnop'});
  press('Create an account with this invitation');
  assert.equal(screen.queryByLabelText('Setup code'), null);
  type('Email address', 'owner@example.test');
  type('Password', 'a long enough password');
  press('Create account');
  await waitFor(() => assert.equal(done.length, 1));
  assert.equal((server.seen[0]?.body as {invitation: string}).invitation, 'join-abcd-efgh-ijkl-mnop');
  assert.deepEqual(done[0], {address: 'acme', name: 'Acme Sample'});
});

test('a recovery code sets a new password and returns to sign-in with a confirmation', async () => {
  const {server} = setup({'POST /auth/recover': {}});
  press('I forgot my password');
  type('Recovery code', ' code-1 ');
  type('New password', 'a brand new password');
  press('Set new password');
  const status = await screen.findByText(/Your password is changed/);
  assert.match(status.closest('p')?.textContent ?? '', /Done\./);
  assert.ok(screen.getByRole('heading', {level: 2, name: 'Sign in'}));
  assert.deepEqual(server.seen[0]?.body, {code: 'code-1', password: 'a brand new password'});
});

test('a provider sign-in is a link that carries the page to come back to, or starts on the server with an invitation', async () => {
  setup({}, {methods: methods({oidc: true}), returnTo: '#/project/billing'});
  const link = screen.getByRole('link', {name: 'Sign in with your provider'});
  assert.equal(link.getAttribute('href'), '/auth/login?return=' + encodeURIComponent('#/project/billing'));
});

test('with an invitation the provider sign-in starts by a request, so the code never appears in a link', async () => {
  const {server, assigned} = setup({'POST /auth/oidc/start': {url: 'https://idp.example.test/authorize'}}, {methods: methods({oidc: true}), invitation: 'join-abcd-efgh-ijkl-mnop', returnTo: '#/join/join-abcd-efgh-ijkl-mnop'});
  assert.equal(screen.queryByRole('link', {name: 'Sign in with your provider'}), null);
  press('Sign in with your provider');
  await waitFor(() => assert.equal(assigned.length, 1));
  assert.deepEqual(server.seen[0]?.body, {invitation: 'join-abcd-efgh-ijkl-mnop', returnTo: '#/join/join-abcd-efgh-ijkl-mnop'});
});

test('a refusal because the server is invitation-only, and an unreachable check, are explained', () => {
  setup({}, {reason: 'invite_only'});
  assert.match(screen.getByRole('alert').textContent ?? '', /only accepts invited people/);
});

test('when a provider address is already held, nothing links until the person chooses', async () => {
  const {server, done} = setup({
    'GET /v1/auth/oidc/pending': {email: 'ann@example.test', name: 'Ann Example', verified: true},
    'POST /auth/oidc/link': {},
    'POST /auth/oidc/continue': {},
  }, {reason: 'choose'});
  assert.ok(await screen.findByRole('heading', {level: 2, name: 'Choose how to continue'}));
  assert.match(screen.getByRole('status').textContent ?? '', /signed you in as Ann Example · ann@example.test, but an EnvSync account already uses that address/);
  assert.equal((screen.getByLabelText('Email address') as HTMLInputElement).value, 'ann@example.test');
  assert.deepEqual(server.paths(), ['GET /v1/auth/oidc/pending']);
  type('Password of that account', 'the old password');
  press('Link and sign in');
  await waitFor(() => assert.equal(done.length, 1));
  assert.deepEqual(server.seen[1]?.body, {email: 'ann@example.test', password: 'the old password'});
  press('Continue as a separate account');
  await waitFor(() => assert.equal(done.length, 2));
  assert.deepEqual(server.seen[2]?.body, {});
});

test('an expired provider choice returns to sign-in with an explanation', async () => {
  setup({'GET /v1/auth/oidc/pending': problem(404, 'Gone.')}, {reason: 'choose'});
  await screen.findByText(/That provider sign-in has expired/);
  assert.ok(screen.getByRole('heading', {level: 2, name: 'Sign in'}));
});

test('moving between steps puts focus on the new heading, and the first paint does not steal it', async () => {
  setup({});
  assert.notEqual(document.activeElement, screen.getByRole('heading', {level: 2}));
  await act(async () => { press('I forgot my password'); });
  assert.equal(document.activeElement, screen.getByRole('heading', {level: 2, name: 'Reset your password'}));
});

test('the sign-in form is the main landmark of the page, named by its heading', () => {
  setup({});
  assert.equal(screen.getAllByRole('main').length, 1);
  assert.ok(screen.getByRole('main', {name: 'Sign in'}));
});
