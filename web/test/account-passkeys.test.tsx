import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApiError} from '../src/api';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {ann, fakeServer, problem, withServices} from '../test-support/fake';
import type {FactorStatus, Passkey} from '../src/types';
import type {Passkeys} from '../src/webauthn';

const laptop: Passkey = {id: 'cred-1', name: 'Work laptop', createdAt: '2026-03-02T10:00:00Z', lastUsedAt: '2026-03-09T08:30:00Z', deviceType: 'multiDevice', backedUp: true};
const none: FactorStatus = {available: true, authenticator: {enabled: false, waiting: false}, recovery: {left: 0, low: false}, passkeys: [], passkeyLimit: 10};
const one: FactorStatus = {...none, recovery: {left: 8, low: false}, passkeys: [laptop]};

function setup(state: {status: FactorStatus}, routes: Record<string, unknown> = {}, passkeys: Partial<Passkeys> = {}) {
  const made: unknown[] = [];
  const fake: Passkeys = {supported: true, create: async options => { made.push(options); return {id: 'new-cred', response: {}}; }, get: async () => ({}), ...passkeys};
  const server = fakeServer({
    'GET /v1/me': ann, 'GET /v1/me/sessions': {items: []}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []},
    'GET /v1/me/factors': () => state.status, ...routes,
  });
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch, passkeys: fake}));
  return {server, made};
}
const card = () => screen.findByRole('region', {name: 'Second step at sign-in'});

test('passkeys are listed by name with dates and a word, never a key, and each can be removed', async () => {
  setup({status: one});
  const region = await card();
  const list = await screen.findByRole('list', {name: 'Passkeys'});
  assert.match(list.textContent ?? '', /Work laptop/);
  assert.match(list.textContent ?? '', /Added 2026-03-02\. Last used 2026-03-09\. Synced between your devices/);
  assert.match(list.textContent ?? '', /On/);
  assert.ok(screen.getByRole('button', {name: 'Remove'}));
  assert.ok(region.querySelector('.st.ok'));
});

test('adding a passkey sends the server options to the browser, keeps what it made, and shows the recovery codes once for a first factor', async () => {
  const state = {status: none};
  const {server, made} = setup(state, {
    'POST /v1/me/factors/passkeys/options': {challenge: 'Y2g', rp: {name: 'EnvSync'}},
    'POST /v1/me/factors/passkeys': () => { state.status = one; return {ok: true, recovery: ['aaaa-1111', 'bbbb-2222']}; },
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Add a passkey'}));
  await screen.findByRole('dialog', {name: 'Add a passkey'});
  fireEvent.change(screen.getByLabelText('Name (optional)'), {target: {value: ' Work laptop '}});
  fireEvent.click(screen.getByRole('button', {name: 'Continue'}));
  const done = await screen.findByRole('dialog', {name: 'Your passkey is on'});
  assert.match(done.textContent ?? '', /aaaa-1111.*bbbb-2222/);
  assert.deepEqual(made, [{challenge: 'Y2g', rp: {name: 'EnvSync'}}]);
  assert.deepEqual(server.seen.find(item => item.method === 'POST' && item.path === '/v1/me/factors/passkeys')?.body, {credential: {id: 'new-cred', response: {}}, name: 'Work laptop'});
  fireEvent.click(screen.getByRole('button', {name: 'Done'}));
  await waitFor(() => assert.ok(screen.getByRole('list', {name: 'Passkeys'}).textContent?.includes('Work laptop')));
});

test('a cancelled ceremony shows a sentence in the sheet and keeps nothing', async () => {
  const {server} = setup({status: none}, {'POST /v1/me/factors/passkeys/options': {challenge: 'Y2g'}}, {
    create: async () => { throw new ApiError(400, 'passkey_cancelled', 'The passkey was not used. Try again.'); },
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Add a passkey'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Continue'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /not used/);
  assert.equal(server.paths().filter(path => path === 'POST /v1/me/factors/passkeys').length, 0);
});

test('a person with a second factor checks it first, then the passkey is added without starting over', async () => {
  const state = {status: {...one, authenticator: {enabled: true, waiting: false}}};
  let tries = 0;
  const {server} = setup(state, {
    'POST /v1/me/factors/passkeys/options': () => (tries++ === 0 ? problem(403, 'Check it is you with your second factor to do this', 'verify_required') : {challenge: 'Y2g'}),
    'POST /v1/me/verify': {ok: true},
    'POST /v1/me/factors/passkeys': {ok: true},
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Add a passkey'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Continue'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {clipboardData: {getData: () => '419273'}});
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  await waitFor(() => assert.ok(server.paths().includes('POST /v1/me/factors/passkeys')));
  assert.deepEqual(server.paths().filter(path => path.includes('passkeys') || path.includes('verify')).slice(0, 4),
    ['POST /v1/me/factors/passkeys/options', 'POST /v1/me/verify', 'POST /v1/me/factors/passkeys/options', 'POST /v1/me/factors/passkeys']);
});

test('removing a passkey asks first and names it, and the id is sent in the path', async () => {
  const state = {status: one};
  const {server} = setup(state, {'DELETE /v1/me/factors/passkeys/cred-1': () => { state.status = none; return {ok: true}; }});
  fireEvent.click(await screen.findByRole('button', {name: 'Remove'}));
  await screen.findByRole('dialog', {name: 'Remove Work laptop'});
  fireEvent.click(screen.getByRole('button', {name: 'Remove passkey'}));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Passkey removed/));
  assert.ok(server.paths().includes('DELETE /v1/me/factors/passkeys/cred-1'));
  await waitFor(() => assert.ok(screen.getByRole('button', {name: 'Add a passkey'})));
});

test('a browser without passkeys says so and offers no add button, and ten passkeys say the limit is reached', async () => {
  setup({status: none}, {}, {supported: false});
  const list = await screen.findByRole('list', {name: 'Passkeys'});
  assert.match(list.textContent ?? '', /This browser cannot use passkeys/);
  assert.equal(screen.queryByRole('button', {name: 'Add a passkey'}), null);
});

test('at the limit the add button is disabled and says why', async () => {
  const many = Array.from({length: 10}, (_, n) => ({...laptop, id: 'c' + n, name: 'Key ' + n}));
  setup({status: {...one, passkeys: many}});
  const button = await screen.findByRole('button', {name: 'Limit reached'});
  assert.equal((button as HTMLButtonElement).disabled, true);
});
