import {render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {ann, fakeServer, withServices} from '../test-support/fake';

const base = {'GET /v1/me': ann, 'GET /v1/me/sessions': {items: []}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []}};
const event = (id: string, action: string, label: string, actor = 'Ann Example') => ({id, occurredAt: '2026-03-02T10:00:00Z', actor: {kind: 'person', id: 'u1', label: actor}, action, subject: {kind: 'key', id: 'k' + id, label}});

test('the account page shows the person\'s own security record with what happened, who did it and when', async () => {
  const page = () => ({items: [event('2', 'key.revoked', 'Laptop'), event('1', 'key.created', 'Laptop'), {...event('3', 'factors.reset', 'Ann Example', 'Operator'), actor: {kind: 'operator', id: 'operator', label: 'Operator'}}], next: null});
  const server = fakeServer({...base, 'GET /v1/me/security?limit=1': page, 'GET /v1/me/security?limit=50': page});
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch}));
  const region = await screen.findByRole('region', {name: 'Security record'});
  const feed = await within(region).findByRole('list', {name: 'Security events'});
  assert.match(feed.textContent ?? '', /key\.revoked.*Laptop/);
  assert.match(feed.textContent ?? '', /key\.created/);
  assert.match(feed.textContent ?? '', /Operator.*factors\.reset/);
  assert.match(region.textContent ?? '', /Only you see this/);
  assert.ok(server.paths().some(path => path.startsWith('GET /v1/me/security?limit=50')));
});

test('a server without the record shows no card and no error', async () => {
  const server = fakeServer(base);
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch}));
  await screen.findByRole('heading', {level: 2, name: 'You'});
  await waitFor(() => assert.ok(server.paths().includes('GET /v1/me/security?limit=1')));
  assert.equal(screen.queryByRole('region', {name: 'Security record'}), null);
  assert.equal(screen.queryByRole('alert'), null);
});
