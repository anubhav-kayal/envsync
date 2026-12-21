import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {projectServer} from '../test-support/project';

const canary = 'canary-7f3k9q2m';
const other = 'canary-b81x04zd';
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const values = 'GET /v1/projects/billing/environments/staging/values?format=json';
const needVerify = () => problem(403, 'Check it is you with your second factor to do this', 'verify_required');

function routes(extra: Record<string, unknown> = {}) {
  return {
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: ['TOKEN', 'API_KEY']},
    [values]: {revision: 4, values: {TOKEN: canary, API_KEY: other}},
    ...extra,
  };
}
function show(extra: Record<string, unknown> = {}) {
  const server = projectServer(routes(extra));
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const row = (name: string) => screen.getByText(name).closest('.vrow') as HTMLElement;
const reveal = (name: string) => fireEvent.click(screen.getByRole('button', {name: 'Reveal the value in ' + name}));

test('names are listed hidden, and no value is requested or present in the page until one is shown', async () => {
  const server = show();
  await screen.findByText('TOKEN');
  assert.deepEqual([...document.querySelectorAll('.vlist .lane-name')].map(item => item.textContent), ['API_KEY', 'TOKEN']);
  assert.ok(!document.body.innerHTML.includes(canary));
  assert.ok(!server.paths().includes('GET /v1/projects/billing/environments/staging/values?format=json'));
  assert.match(row('TOKEN').textContent ?? '', /Hidden/);
});

test('showing a value reads the environment once, shows only that value, and hiding removes it from the page', async () => {
  const server = show();
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await within(row('TOKEN')).findByText(canary);
  assert.ok(!document.body.textContent?.includes(other), 'the other value is read but not shown');
  assert.match(row('TOKEN').textContent ?? '', /Shown/);
  fireEvent.click(screen.getByRole('button', {name: 'Hide the value in TOKEN'}));
  assert.ok(!document.body.innerHTML.includes(canary));
  reveal('API_KEY');
  await within(row('API_KEY')).findByText(other);
  assert.equal(server.paths().filter(path => path === values).length, 1, 'the second show reuses what was read');
});

test('a value is checked behind the second factor, and the show goes on after a good code', async () => {
  let tries = 0;
  const server = show({[values]: () => tries++ === 0 ? needVerify() : {revision: 4, values: {TOKEN: canary}}, 'POST /v1/me/verify': {ok: true}});
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await screen.findByRole('dialog', {name: 'Check it is you'});
  assert.ok(!document.body.innerHTML.includes(canary));
  fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {clipboardData: {getData: () => '419273'}});
  fireEvent.click(screen.getByRole('button', {name: 'Check and continue'}));
  await within(row('TOKEN')).findByText(canary);
  assert.ok(server.paths().includes('POST /v1/me/verify'));
});

test('a person without a second factor is told why, and nothing is shown', async () => {
  show({[values]: problem(403, 'Set up a second factor to read stored values', 'factor_required')});
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await screen.findByText(/Set up a second factor to read stored values/);
  assert.match(row('TOKEN').textContent ?? '', /Hidden/);
});

test('lock ends the check on this session and drops every value from the page', async () => {
  const server = show({'DELETE /v1/me/verify': {ok: true}});
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await within(row('TOKEN')).findByText(canary);
  fireEvent.click(screen.getByRole('button', {name: 'Lock values'}));
  await waitFor(() => assert.ok(server.paths().includes('DELETE /v1/me/verify')));
  assert.ok(!document.body.innerHTML.includes(canary));
  assert.match(row('TOKEN').textContent ?? '', /Hidden/);
  assert.equal(screen.queryByRole('button', {name: 'Lock values'}), null);
  reveal('TOKEN');
  await waitFor(() => assert.equal(server.paths().filter(path => path === values).length, 2), {timeout: 2000});
});

test('a shown value is copied and never written to browser storage', async () => {
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async (text: string) => { copied = text; }}, configurable: true});
  show();
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await within(row('TOKEN')).findByText(canary);
  fireEvent.click(screen.getByRole('button', {name: 'Copy the value in TOKEN'}));
  await waitFor(() => assert.equal(copied, canary));
  assert.ok(![localStorage, sessionStorage].some(store => JSON.stringify({...store}).includes(canary)));
});

test('Hide all drops what was read, so showing a value again reads the server again', async () => {
  const server = show();
  await screen.findByText('TOKEN');
  reveal('TOKEN');
  await within(row('TOKEN')).findByText(canary);
  fireEvent.click(screen.getByRole('button', {name: 'Hide all'}));
  assert.ok(!document.body.innerHTML.includes(canary));
  reveal('TOKEN');
  await within(row('TOKEN')).findByText(canary);
  assert.equal(server.paths().filter(path => path === values).length, 2);
});
