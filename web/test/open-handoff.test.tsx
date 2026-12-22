import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OpenHandoff} from '../src/routes/OpenHandoff';
import {problem, fakeServer, withServices} from '../test-support/fake';
import {sealHandoff} from '../../src/envelope.mjs';

const token = 'hand-' + 'Q'.repeat(22);
const canary = 'canary-' + 'd8f2k6m0s4';

function showOpen(server: ReturnType<typeof fakeServer>, secret = 'S'.repeat(43)) {
  render(withServices(<OpenHandoff token={token} secret={secret} />, {fetch: server.fetch}));
}

test('the open page only looks until it is asked to open, then unseals the text here', async () => {
  const sealed = await sealHandoff('DATABASE_URL=' + canary);
  const server = fakeServer({
    'POST /v1/handoffs/status': {state: 'ready', expiresAt: '2026-12-21T19:00:00Z', singleOpen: true},
    'POST /v1/handoffs/open': {expiresAt: '2026-12-21T19:00:00Z', payload: sealed.payload},
  });
  showOpen(server, sealed.key);
  assert.ok(await screen.findByRole('button', {name: 'Open this handoff'}));
  assert.match(document.body.textContent ?? '', /opens once: opening it uses it up/);
  assert.deepEqual(server.paths(), ['POST /v1/handoffs/status'], 'a look never opens');
  fireEvent.click(screen.getByRole('button', {name: 'Open this handoff'}));
  const text = await screen.findByRole('textbox', {name: 'The shared text'}) as HTMLTextAreaElement;
  assert.equal(text.value, 'DATABASE_URL=' + canary);
  assert.equal(JSON.stringify(server.seen).includes(sealed.key), false, 'the key was never sent');
  cleanup();
});

test('expired, withdrawn, opened and unknown each read differently, with a shape and a word', async () => {
  const seen = new Map<string, string>();
  for (const [code, word] of [['handoff_expired', 'Expired'], ['handoff_withdrawn', 'Withdrawn'], ['handoff_opened', 'Opened already'], ['handoff_unknown', 'Not found']] as const) {
    showOpen(fakeServer({'POST /v1/handoffs/status': problem(code === 'handoff_unknown' ? 404 : 410, 'gone', code)}));
    await screen.findByText(word);
    seen.set(code, document.body.textContent ?? '');
    assert.equal(screen.queryByRole('button', {name: 'Open this handoff'}), null);
    cleanup();
  }
  assert.equal(new Set(seen.values()).size, 4);
});

test('a wrong key says the link is damaged and shows nothing, and a failure to check says so', async () => {
  const sealed = await sealHandoff('x');
  showOpen(fakeServer({'POST /v1/handoffs/status': {state: 'ready', expiresAt: '2026-12-21T19:00:00Z', singleOpen: false}, 'POST /v1/handoffs/open': {payload: sealed.payload}}));
  fireEvent.click(await screen.findByRole('button', {name: 'Open this handoff'}));
  await waitFor(() => assert.match(document.body.textContent ?? '', /could not be opened with this link/));
  assert.equal(screen.queryByRole('textbox', {name: 'The shared text'}), null);
  cleanup();
  showOpen(fakeServer({'POST /v1/handoffs/status': problem(429, 'Too many attempts', 'rate_limited', {'retry-after': '30'})}));
  assert.ok(await screen.findByText(/Too many attempts/));
  cleanup();
});
