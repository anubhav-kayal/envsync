import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {ReauthProvider} from '../src/routes/Reauth';
import {useAct} from '../src/routes/useAct';
import {useServices} from '../src/services';
import {fakeServer, problem, withServices} from '../test-support/fake';
import type {Passkeys} from '../src/webauthn';

const needVerify = () => problem(403, 'Check it is you with your second factor to do this', 'verify_required');
const needRecent = () => problem(403, 'Sign in again to do this', 'recent_signin');

/** A protected action behind `useAct`, as a button; `outcomes` are what the first calls answer. */
function Action({onDone}: {onDone: () => void}) {
  const act = useAct();
  const {call} = useServices();
  return <button type="button" onClick={() => void act(async () => { await call('DELETE', '/v1/organizations/acme'); onDone(); })}>Delete it</button>;
}
function setup(routes: Record<string, unknown>) {
  const server = fakeServer(routes);
  let done = 0;
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Action onDone={() => { done += 1; }} /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return {server, done: () => done};
}
const digits = (code: string) => fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {clipboardData: {getData: () => code}});

test('a protected action that wants a second factor opens the check, and repeats once the code is good', async () => {
  let tries = 0;
  const {server, done} = setup({'DELETE /v1/organizations/acme': () => (tries++ === 0 ? needVerify() : {ok: true}), 'POST /v1/me/verify': {ok: true}});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  const sheet = await screen.findByRole('dialog', {name: 'Check it is you'});
  assert.match(sheet.textContent ?? '', /unlocks protected actions in this browser for 10 minutes/);
  digits('419273');
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  await waitFor(() => assert.equal(done(), 1));
  assert.deepEqual(server.paths(), ['DELETE /v1/organizations/acme', 'POST /v1/me/verify', 'DELETE /v1/organizations/acme']);
  assert.deepEqual(server.seen[1]?.body, {code: '419273'});
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
});

test('a wrong code is explained, clears the boxes and keeps the check open without repeating the action', async () => {
  const {server, done} = setup({'DELETE /v1/organizations/acme': needVerify(), 'POST /v1/me/verify': problem(401, 'That code is not valid, or it was already used. Wait for the next code from your app', 'code')});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  digits('000000');
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /not valid/);
  assert.equal((screen.getByLabelText('Digit 1 of 6') as HTMLInputElement).value, '');
  assert.equal(done(), 0);
  assert.equal(server.paths().filter(path => path.startsWith('DELETE')).length, 1);
});

test('a short code is refused before anything is sent', async () => {
  const {server} = setup({'DELETE /v1/organizations/acme': needVerify()});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /all six digits/);
  assert.equal(server.paths().includes('POST /v1/me/verify'), false);
});

test('a recovery code can be used in the check instead', async () => {
  let tries = 0;
  const {server, done} = setup({'DELETE /v1/organizations/acme': () => (tries++ === 0 ? needVerify() : {ok: true}), 'POST /v1/me/verify': {ok: true}});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.click(screen.getByRole('button', {name: 'Use a recovery code instead'}));
  fireEvent.change(screen.getByLabelText('Recovery code'), {target: {value: ' aaaa-1111 '}});
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  await waitFor(() => assert.equal(done(), 1));
  assert.deepEqual(server.seen[1]?.body, {recovery: 'aaaa-1111'});
});

test('a recent-sign-in failure still opens the password sheet, not the second-factor check', async () => {
  setup({'DELETE /v1/organizations/acme': needRecent()});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Confirm it is you'});
  assert.equal(screen.queryByRole('dialog', {name: 'Check it is you'}), null);
});

test('the check can be cancelled with Escape and nothing runs', async () => {
  const {done} = setup({'DELETE /v1/organizations/acme': needVerify()});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  const sheet = await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.keyDown(sheet, {key: 'Escape'});
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  assert.equal(done(), 0);
});

function setupWith(routes: Record<string, unknown>, passkeys: Passkeys) {
  const server = fakeServer(routes);
  let done = 0;
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Action onDone={() => { done += 1; }} /></ReauthProvider></ToastProvider>, {fetch: server.fetch, passkeys}));
  return {server, done: () => done};
}
const factorStatus = (authenticator: boolean, passkeys: number) => ({available: true, authenticator: {enabled: authenticator, waiting: false}, recovery: {left: 8, low: false},
  passkeys: Array.from({length: passkeys}, (_, n) => ({id: 'p' + n, name: 'Key ' + n, createdAt: '2026-01-01T00:00:00Z', lastUsedAt: null, deviceType: 'singleDevice', backedUp: false})), passkeyLimit: 10});

test('a person with a passkey and an authenticator can switch to the passkey, which is checked and then the action repeats', async () => {
  let tries = 0;
  const seen: unknown[] = [];
  const {server, done} = setupWith({
    'DELETE /v1/organizations/acme': () => (tries++ === 0 ? needVerify() : {ok: true}),
    'GET /v1/me/factors': factorStatus(true, 1),
    'POST /v1/me/verify/passkey': {challenge: 'ch'},
    'POST /v1/me/verify': {ok: true},
  }, {supported: true, create: async () => ({}), get: async options => { seen.push(options); return {id: 'cred'}; }});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.click(await screen.findByRole('button', {name: 'Use a passkey instead'}));
  fireEvent.click(screen.getByRole('button', {name: 'Use passkey and continue'}));
  await waitFor(() => assert.equal(done(), 1));
  assert.deepEqual(seen, [{challenge: 'ch'}]);
  assert.deepEqual(server.seen.find(item => item.path === '/v1/me/verify')?.body, {passkey: {id: 'cred'}});
});

test('a person with only a passkey is asked for the passkey first, with a recovery code as the other way', async () => {
  setupWith({'DELETE /v1/organizations/acme': needVerify(), 'GET /v1/me/factors': factorStatus(false, 2)}, {supported: true, create: async () => ({}), get: async () => ({})});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  await screen.findByRole('button', {name: 'Use passkey and continue'});
  assert.equal(screen.queryByLabelText('Digit 1 of 6'), null);
  assert.equal(screen.queryByRole('button', {name: 'Use my authenticator app instead'}), null);
  fireEvent.click(screen.getByRole('button', {name: 'Use a recovery code instead'}));
  assert.ok(screen.getByLabelText('Recovery code'));
});

test('a browser without passkeys is not asked about them and keeps the code boxes', async () => {
  const {server} = setupWith({'DELETE /v1/organizations/acme': needVerify()}, {supported: false, create: async () => ({}), get: async () => ({})});
  fireEvent.click(screen.getByRole('button', {name: 'Delete it'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  assert.ok(screen.getByLabelText('Digit 1 of 6'));
  assert.equal(server.paths().includes('GET /v1/me/factors'), false);
});
