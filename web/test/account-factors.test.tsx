import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {ann, fakeServer, problem, withServices} from '../test-support/fake';
import type {FactorStatus} from '../src/types';

const off: FactorStatus = {available: true, authenticator: {enabled: false, waiting: false}, recovery: {left: 0, low: false}};
const on: FactorStatus = {available: true, authenticator: {enabled: true, waiting: false}, recovery: {left: 8, low: false}};
const begun = {secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', uri: 'otpauth://totp/EnvSync:ann%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=EnvSync'};

function setup(state: {status: FactorStatus}, routes: Record<string, unknown> = {}) {
  const server = fakeServer({
    'GET /v1/me': ann, 'GET /v1/me/sessions': {items: []}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []},
    'GET /v1/me/factors': () => state.status, ...routes,
  });
  const saved: string[] = [];
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch, download: (_name, text) => saved.push(text)}));
  return {server, saved};
}
const card = () => screen.findByRole('region', {name: 'Second step at sign-in'});
const digits = (code: string) => fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {clipboardData: {getData: () => code}});

test('without a key file the card says setup is off and offers nothing to press', async () => {
  setup({status: {...off, available: false}});
  const region = await card();
  assert.match(region.textContent ?? '', /Authenticator setup is off on this server/);
  assert.equal(region.querySelectorAll('button').length, 0);
});

test('an account page on a server without factor routes shows no second-step card and no error', async () => {
  const server = fakeServer({'GET /v1/me': ann, 'GET /v1/me/sessions': {items: []}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []}});
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch}));
  await screen.findByRole('heading', {level: 3, name: 'You'});
  await waitFor(() => assert.ok(server.paths().includes('GET /v1/me/factors')));
  assert.equal(screen.queryByRole('region', {name: 'Second step at sign-in'}), null);
  assert.equal(screen.queryByRole('alert'), null);
});

test('setup shows the code as a picture and the key as text, and confirming shows the recovery codes once', async () => {
  const state = {status: off};
  const {server} = setup(state, {
    'POST /v1/me/factors/authenticator': begun,
    'POST /v1/me/factors/authenticator/confirm': () => { state.status = on; return {ok: true, recovery: ['aaaa-1111', 'bbbb-2222']}; },
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Set up'}));
  const sheet = await screen.findByRole('dialog', {name: 'Set up an authenticator app'});
  assert.ok(sheet.querySelector('svg.qr'));
  assert.equal(sheet.querySelector('[style]'), null);
  assert.equal(screen.getByLabelText('Setup key').textContent, 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ');
  digits('419273');
  fireEvent.click(screen.getByRole('button', {name: 'Confirm and turn on'}));
  const done = await screen.findByRole('dialog', {name: 'Your authenticator is on'});
  assert.match(done.textContent ?? '', /aaaa-1111.*bbbb-2222/);
  assert.deepEqual(server.seen.at(-1)?.body, {code: '419273'});
  fireEvent.click(screen.getByRole('button', {name: 'Done'}));
  await waitFor(() => assert.match((screen.getByRole('region', {name: 'Second step at sign-in'}).textContent ?? ''), /On.*8 codes left/));
});

test('a code that is too short is refused before anything is sent, and a wrong one is explained', async () => {
  const {server} = setup({status: off}, {
    'POST /v1/me/factors/authenticator': begun,
    'POST /v1/me/factors/authenticator/confirm': problem(400, 'That code is not valid. Check the time on your phone and try the next one', 'code'),
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Set up'}));
  await screen.findByRole('dialog', {name: 'Set up an authenticator app'});
  fireEvent.click(screen.getByRole('button', {name: 'Confirm and turn on'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /Enter all six digits/);
  assert.equal(server.paths().filter(path => path.includes('confirm')).length, 0);
  digits('000000');
  fireEvent.click(screen.getByRole('button', {name: 'Confirm and turn on'}));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /not valid/));
  assert.equal((screen.getByLabelText('Digit 1 of 6') as HTMLInputElement).value, '', 'the digits are cleared');
});

test('an old sign-in asks to confirm it is you, then carries on with the setup', async () => {
  let tries = 0;
  setup({status: off}, {
    'POST /v1/me/factors/authenticator': () => (tries++ === 0 ? problem(403, 'Sign in again to do this', 'recent_signin') : begun),
    'POST /v1/me/reauth': {ok: true},
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Set up'}));
  await screen.findByRole('dialog', {name: 'Confirm it is you'});
  fireEvent.change(screen.getByLabelText('Your current password'), {target: {value: 'a long enough password'}});
  fireEvent.click(screen.getByRole('button', {name: 'Confirm and continue'}));
  await screen.findByRole('dialog', {name: 'Set up an authenticator app'});
});

test('removal asks first, says what changes, and then the card shows it off', async () => {
  const state = {status: on};
  setup(state, {'DELETE /v1/me/factors/authenticator': () => { state.status = off; return {ok: true}; }});
  fireEvent.click(await screen.findByRole('button', {name: 'Remove'}));
  const sheet = await screen.findByRole('dialog', {name: 'Remove your authenticator'});
  assert.match(sheet.textContent ?? '', /recovery codes stop working/);
  fireEvent.click(screen.getByRole('button', {name: 'Remove authenticator'}));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /authenticator is removed/));
  await waitFor(() => assert.ok(screen.getByRole('button', {name: 'Set up'})));
});

test('new recovery codes are shown once, can be saved as a file, and a low count is flagged with a word', async () => {
  const {saved} = setup({status: {...on, recovery: {left: 1, low: true}}}, {'POST /v1/me/factors/recovery': {ok: true, recovery: ['cccc-3333']}});
  const region = await card();
  await waitFor(() => assert.match(region.textContent ?? '', /1 code left/));
  assert.match(region.textContent ?? '', /Running low/);
  fireEvent.click(screen.getByRole('button', {name: 'Make new codes'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Download as a text file'}));
  assert.deepEqual(saved, ['cccc-3333\n']);
  fireEvent.click(screen.getByRole('button', {name: 'I have saved them'}));
  await waitFor(() => assert.equal(screen.queryByRole('group', {name: 'Recovery codes'}), null));
});

test('removing the authenticator asks for a fresh second factor, not a password, and then removes it', async () => {
  const state = {status: on};
  let tries = 0;
  const {server} = setup(state, {
    'DELETE /v1/me/factors/authenticator': () => {
      if (tries++ === 0) return problem(403, 'Check it is you with your second factor to do this', 'verify_required');
      state.status = off;
      return {ok: true};
    },
    'POST /v1/me/verify': {ok: true},
  });
  fireEvent.click(await screen.findByRole('button', {name: 'Remove'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Remove authenticator'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  digits('419273');
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  await waitFor(() => assert.ok(screen.getByRole('button', {name: 'Set up'})));
  assert.deepEqual(server.paths().filter(path => path.includes('factors/authenticator') || path.includes('verify')), ['DELETE /v1/me/factors/authenticator', 'POST /v1/me/verify', 'DELETE /v1/me/factors/authenticator']);
});
