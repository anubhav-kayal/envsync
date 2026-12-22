import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Handoffs} from '../src/routes/Handoffs';
import {problem, fakeServer, withServices} from '../test-support/fake';
import {ReauthProvider} from '../src/routes/Reauth';
import {openHandoff} from '../../src/envelope.mjs';

const canary = 'canary-' + 'd8f2k6m0s4';
const token = 'hand-' + 'Q'.repeat(22);
const mine = [
  {id: 'h1', state: 'ready', expiresAt: '2026-12-21T18:00:00Z', singleOpen: true, createdAt: '2026-12-21T12:00:00Z'},
  {id: 'h2', state: 'opened', expiresAt: '2026-12-21T09:00:00Z', singleOpen: true, createdAt: '2026-12-21T08:00:00Z'},
  {id: 'h3', state: 'expired', expiresAt: '2026-12-20T09:00:00Z', singleOpen: false, createdAt: '2026-12-20T08:00:00Z'},
  {id: 'h4', state: 'withdrawn', expiresAt: '2026-12-20T19:00:00Z', singleOpen: false, createdAt: '2026-12-20T08:00:00Z'},
];

function showCard(server: ReturnType<typeof fakeServer>) {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Handoffs /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
}

test('handoffs are listed with a shape and a word for each state, and only a ready one can be withdrawn', async () => {
  showCard(fakeServer({'GET /v1/me/handoffs': {items: mine}}));
  const card = await screen.findByRole('region', {name: 'Handoffs'});
  await within(card).findByText('Ready');
  for (const word of ['Ready', 'Opened', 'Expired', 'Withdrawn']) assert.ok(within(card).getByText(word), word);
  assert.equal(within(card).getAllByRole('button', {name: /Withdraw the handoff/}).length, 1);
  cleanup();
});

test('an empty list and a failed list say so in words', async () => {
  showCard(fakeServer({'GET /v1/me/handoffs': {items: []}}));
  assert.ok(await screen.findByText('No handoffs yet.'));
  cleanup();
  showCard(fakeServer({'GET /v1/me/handoffs': problem(500, 'The list could not be read')}));
  assert.ok(await screen.findByText(/could not be read/));
  cleanup();
});

test('making a handoff seals the text in the browser, sends only the sealed form, and shows the link with the key once', async () => {
  const server = fakeServer({'GET /v1/me/handoffs': {items: []}, 'POST /v1/handoffs': {id: 'h9', token, expiresAt: '2026-12-21T19:00:00Z', singleOpen: true}});
  showCard(server);
  const card = await screen.findByRole('region', {name: 'Handoffs'});
  await within(card).findByText('No handoffs yet.');
  fireEvent.click(within(card).getByRole('button', {name: 'Share a handoff'}));
  const sheet = screen.getByRole('dialog', {name: 'Share a handoff'});
  assert.match(sheet.textContent ?? '', /Anyone who has the link can read this, as often as they like\. EnvSync erases it in 1 hour from now\./);
  fireEvent.change(within(sheet).getByLabelText('Text to share'), {target: {value: 'DATABASE_URL=' + canary}});
  fireEvent.change(within(sheet).getByLabelText('How long it lasts'), {target: {value: '21600'}});
  fireEvent.click(within(sheet).getByRole('checkbox', {name: /Open once/}));
  assert.match(sheet.textContent ?? '', /read this, once\. EnvSync erases it in 6 hours/);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make link'}));
  const block = await within(card).findByRole('group', {name: 'Handoff link'});
  const sent = server.seen.find(item => item.method === 'POST')?.body as {payload: string; lifetime: number; singleOpen: boolean};
  assert.deepEqual([sent.lifetime, sent.singleOpen], [21600, true]);
  const link = (within(block).getByRole('textbox', {name: 'Handoff link'}) as HTMLInputElement).value;
  const key = link.split('/').at(-1) ?? '';
  assert.match(link, /\/#\/handoff\/hand-Q{22}\/[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(server.seen).includes(canary) || JSON.stringify(server.seen).includes(key), false, 'neither the text nor the key was sent');
  assert.equal(await openHandoff(sent.payload, key), 'DATABASE_URL=' + canary);
  cleanup();
});


test('a signed-out or refused list says so, and a refused make says why and shows no link', async () => {
  showCard(fakeServer({'GET /v1/me/handoffs': problem(401, 'Sign in to continue', 'signin')}));
  assert.ok(await screen.findByText(/Sign in to continue/));
  cleanup();
  const server = fakeServer({'GET /v1/me/handoffs': {items: []}, 'POST /v1/handoffs': problem(409, 'You have as many live handoffs as one may have. Withdraw one first', 'handoff_limit')});
  showCard(server);
  const card = await screen.findByRole('region', {name: 'Handoffs'});
  await within(card).findByText('No handoffs yet.');
  fireEvent.click(within(card).getByRole('button', {name: 'Share a handoff'}));
  const sheet = screen.getByRole('dialog', {name: 'Share a handoff'});
  fireEvent.change(within(sheet).getByLabelText('Text to share'), {target: {value: 'one secret ' + canary}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make link'}));
  await within(sheet).findByText(/as many live handoffs as one may have/);
  assert.equal(within(card).queryByRole('group', {name: 'Handoff link'}), null);
  cleanup();
});

test('withdrawing asks a plain question, with nothing to type, and sends the withdrawal when confirmed', async () => {
  const server = fakeServer({'GET /v1/me/handoffs': {items: mine}, 'DELETE /v1/me/handoffs/h1': {ok: true}});
  showCard(server);
  const card = await screen.findByRole('region', {name: 'Handoffs'});
  fireEvent.click(await within(card).findByRole('button', {name: /Withdraw the handoff/}));
  const sheet = screen.getByRole('dialog', {name: 'Withdraw this handoff'});
  assert.equal(within(sheet).queryAllByRole('textbox').length, 0, 'no name to type');
  assert.equal(server.seen.some(item => item.method === 'DELETE'), false, 'asking sends nothing');
  fireEvent.click(within(sheet).getByRole('button', {name: 'Withdraw handoff'}));
  await waitFor(() => assert.ok(server.paths().includes('DELETE /v1/me/handoffs/h1')));
  await waitFor(() => assert.equal(screen.queryAllByRole('dialog').length, 0));
  cleanup();
});
