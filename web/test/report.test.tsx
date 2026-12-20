import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Report} from '../src/routes/Report';
import {fakeServer, problem, withServices} from '../test-support/fake';
import type {Methods} from '../src/types';

const scan = (...statuses: ('present' | 'absent' | 'unknown')[]) => ({
  checks: statuses.map((status, index) => ({key: 'KEY_' + index, target: 'billing/production', status, evidence: index === 0 ? [{file: 'src/a.ts', line: 3}] : []})),
  findings: [],
});
const scans = {items: [{id: 'scan-two-aaaa', revision: 'bbbbbbbbbbbbbbbb', receivedAt: '2026-12-02T10:00:00Z'}, {id: 'scan-one-aaaa', revision: 'aaaaaaaaaaaaaaaa', receivedAt: '2026-12-01T10:00:00Z'}]};
const connected = (extra: Record<string, unknown> = {}) => fakeServer({
  'GET /v1/projects/billing/scans': scans,
  'GET /v1/projects/billing/audit-events': {items: [{occurredAt: '2026-12-02T10:00:00Z', scanId: 'scan-two-aaaa'}]},
  'GET /v1/projects/billing/scans/scan-two-aaaa': scan('present', 'absent'),
  'GET /v1/projects/billing/scans/scan-one-aaaa': scan('unknown'),
  ...extra,
});

function open(server: ReturnType<typeof fakeServer>, options: {methods?: Methods; project?: string} = {}) {
  render(withServices(<Report project={options.project} />, {fetch: server.fetch, methods: options.methods ?? {oidc: false}}));
}
const connect = (project: string, token: string) => {
  fireEvent.change(screen.getByLabelText('Project ID'), {target: {value: project}});
  fireEvent.change(screen.getByLabelText('Reader token'), {target: {value: token}});
  fireEvent.click(screen.getByRole('button', {name: 'Open project reports'}));
};

test('first visit shows sample evidence without credentials or any request', () => {
  const server = fakeServer({});
  open(server);
  assert.equal(server.seen.length, 0);
  assert.equal(document.querySelector('.scope')?.textContent, 'Sample project / Billing');
  assert.equal(screen.getByRole('heading', {level: 1, name: 'Configuration review'}).textContent, 'Configuration review');
  assert.match(screen.getByRole('group', {name: 'Summary'}).textContent ?? '', /1\s*Missing.*2\s*Present.*1\s*Unknown/);
  assert.equal(screen.getByRole('complementary', {name: 'Variable evidence'}).querySelector('h2')?.textContent, 'DATABASE_URL', 'the first missing variable is selected');
  assert.equal(screen.getAllByRole('button', {name: 'DATABASE_URL'})[0]?.getAttribute('aria-current'), 'true');
  assert.equal((screen.getByLabelText('Reader token') as HTMLInputElement).required, true);
});

test('the sample is drawn as one card per environment, and selecting a variable shows its files', () => {
  open(fakeServer({}));
  const cards = document.querySelectorAll('.lane');
  assert.deepEqual([...cards].map(card => card.getAttribute('aria-label')), ['staging', 'production']);
  assert.match(cards[1]?.textContent ?? '', /1 missing/);
  fireEvent.click(screen.getByRole('button', {name: 'PAYMENT_API_KEY'}));
  const rail = screen.getByRole('complementary', {name: 'Variable evidence'});
  assert.equal(rail.querySelector('h2')?.textContent, 'PAYMENT_API_KEY');
  assert.equal(rail.querySelector('code')?.textContent, 'src/billing/payments.ts:8');
  assert.match(document.body.textContent ?? '', /missing required · DATABASE_URL · billing\/production/);
});

test('invalid credentials show a specific error while the sample stays visible', async () => {
  open(fakeServer({'GET /v1/projects/billing/scans': new Response(null, {status: 401}), 'GET /v1/projects/billing/audit-events': new Response(null, {status: 401})}));
  connect('billing', 'invalid');
  assert.match((await screen.findByRole('alert')).textContent ?? '', /reader token/);
  assert.equal(document.querySelector('.scope')?.textContent, 'Sample project / Billing');
  assert.equal(screen.getAllByRole('row').length, 5);
});

test('a connected project replaces the sample, sends the token as a bearer, and clears it from the form', async () => {
  const server = connected();
  open(server);
  connect(' billing ', ' secret-token ');
  await screen.findByText('Connected project / billing');
  assert.equal(server.seen[0]?.headers.authorization, 'Bearer secret-token');
  assert.equal((screen.getByLabelText('Reader token') as HTMLInputElement).value, '');
  assert.equal(screen.getByRole('complementary', {name: 'Variable evidence'}).querySelector('h2')?.textContent, 'KEY_1');
  assert.match(screen.getByRole('region', {name: 'Publication history'}).textContent ?? '', /Scan scan-two published/);
  const picker = screen.getByLabelText('Published scan') as HTMLSelectElement;
  assert.deepEqual([...picker.options].map(option => option.value), ['scan-two-aaaa', 'scan-one-aaaa']);
});

test('choosing another scan loads it, and Sample report goes back to the sample', async () => {
  const server = connected();
  open(server);
  connect('billing', 'secret');
  await screen.findByText('Connected project / billing');
  fireEvent.change(screen.getByLabelText('Published scan'), {target: {value: 'scan-one-aaaa'}});
  await waitFor(() => assert.equal(screen.getAllByRole('row').length, 2));
  assert.ok(server.paths().includes('GET /v1/projects/billing/scans/scan-one-aaaa'));
  fireEvent.click(screen.getByRole('button', {name: 'Sample report'}));
  assert.equal(document.querySelector('.scope')?.textContent, 'Sample project / Billing');
  assert.equal(screen.queryByLabelText('Published scan'), null);
});

test('a project with no scans and a failing server each get their own sentence', async () => {
  open(connected({'GET /v1/projects/billing/scans': {items: []}}));
  connect('billing', 'secret');
  assert.match((await screen.findByRole('alert')).textContent ?? '', /No reports published yet\. Publish a scan from the EnvSync CLI, then try again\./);
});

test('a server error says the report could not be loaded', async () => {
  open(connected({'GET /v1/projects/billing/audit-events': problem(500, 'x')}));
  connect('billing', 'secret');
  assert.match((await screen.findByRole('alert')).textContent ?? '', /The server could not load this report\. Try again\./);
});

test('a signed-in person opens a project with no token, because the session is the credential', async () => {
  const server = connected();
  open(server, {project: 'billing'});
  await screen.findByText('Connected project / billing');
  assert.equal(server.seen[0]?.headers.authorization, undefined);
  assert.equal(screen.queryByLabelText('Reader token'), null, 'no connect form when a project is open by session');
});

test('with a provider the token is optional, SSO is offered, and the projects of the session open with one click', async () => {
  const server = connected({'GET /v1/me/projects': {items: [{project: 'billing', role: 'reader'}]}});
  open(server, {methods: {oidc: true}});
  assert.equal((screen.getByLabelText('Reader token') as HTMLInputElement).required, false);
  assert.equal(screen.getByRole('link', {name: 'Sign in with SSO'}).getAttribute('href'), '/auth/login');
  assert.ok(screen.getByRole('button', {name: 'Sign out'}));
  const list = await screen.findByRole('button', {name: 'billing'});
  assert.match(list.closest('li')?.textContent ?? '', /reader/);
  fireEvent.click(list);
  await screen.findByText('Connected project / billing');
  assert.equal(server.seen.find(item => item.path === '/v1/projects/billing/scans')?.headers.authorization, undefined);
});
