import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Activity, csvCell, toCsv} from '../src/routes/Activity';
import {fakeServer, problem, withServices} from '../test-support/fake';

const entry = (id: number, extra: Record<string, unknown> = {}) => ({
  id: String(id), occurredAt: '2026-12-18T09:30:00Z', actor: {kind: 'person', label: 'Ann Example'}, action: 'policy.updated',
  subject: {kind: 'policy', id: 'billing'}, detail: {from: 1, to: 2}, address: '192.0.2.7', ...extra,
});
const base = '/v1/projects/billing/activity';

function open(answer: unknown, downloads: {name: string; text: string}[] = []) {
  const server = fakeServer({['GET ' + base + '?limit=50']: answer, ['GET ' + base + '?limit=100']: answer});
  // Any filtered request is answered by the same route table by matching on the path start.
  const routed = async (input: string, init?: RequestInit) => server.fetch(input.startsWith(base) ? base + (input.includes('limit=100') ? '?limit=100' : '?limit=50') : input, init)
    .then(response => { server.seen[server.seen.length - 1]!.path = input; return response; });
  render(withServices(<Activity base={base} file="activity-billing.csv" label="Activity in this project" />, {fetch: routed, download: (name, text) => { downloads.push({name, text}); }}));
  return server;
}

test('a CSV cell is quoted, and text a spreadsheet would run as a formula is made plain', () => {
  assert.equal(csvCell('plain'), '"plain"');
  assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(csvCell('=HYPERLINK("http://example.test")'), '"\'=HYPERLINK(""http://example.test"")"');
  for (const text of ['+1', '-2', '@sum']) assert.equal(csvCell(text), '"\'' + text + '"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell({a: 1}), '"{""a"":1}"');
});

test('the CSV has a header and one line per entry, ending in a line break', () => {
  const lines = toCsv([entry(2, {address: undefined}), entry(1, {subject: {kind: 'policy', id: 'billing', label: '=bad'}})] as never).split('\r\n');
  assert.equal(lines[0], '"id","time","actor_kind","actor","action","subject_kind","subject","address","detail"');
  assert.match(lines[1] ?? '', /^"2","2026-12-18T09:30:00Z","person","Ann Example","policy.updated","policy","billing","",/);
  assert.match(lines[2] ?? '', /"'=bad"/);
  assert.equal(lines.length, 4);
});

test('the ledger lists entries with exact time, who, what, about and where from', async () => {
  open({items: [entry(2), entry(1, {actor: {kind: 'file_credential', label: 'writer credential'}, action: 'scan.published', address: undefined})], next: null});
  await screen.findByText('writer credential');
  const text = document.body.textContent ?? '';
  assert.match(text, /12-18 09:30.*Ann Example.*policy\.updated.*billing · policy · from 192\.0\.2\.7/);
  assert.match(text, /scan\.published.*billing · policy/);
  assert.equal(screen.getByRole('list', {name: 'Activity in this project'}).children.length, 2);
});

test('filters are sent as the server reads them, and a date alone covers its whole day', async () => {
  const server = open({items: [], next: null});
  await screen.findByText('No activity matches these filters');
  fireEvent.change(screen.getByLabelText('Action'), {target: {value: ' policy.updated '}});
  fireEvent.change(screen.getByLabelText('Who'), {target: {value: 'person'}});
  fireEvent.change(screen.getByLabelText('From date'), {target: {value: '2026-12-01'}});
  fireEvent.change(screen.getByLabelText('Until date'), {target: {value: '2026-12-18'}});
  fireEvent.click(screen.getByRole('button', {name: 'Show'}));
  await waitFor(() => assert.equal(server.seen.length, 2));
  const sent = new URLSearchParams(server.seen[1]!.path.split('?')[1]);
  assert.deepEqual(Object.fromEntries(sent), {limit: '50', action: 'policy.updated', actor: 'person', since: '2026-12-01', until: '2026-12-18T23:59:59Z'});
});

test('older entries are added below the first page with the cursor the server gave', async () => {
  let step = 0;
  const server = open(() => step++ === 0 ? {items: [entry(3)], next: '3'} : {items: [entry(2)], next: null});
  await screen.findByRole('button', {name: 'Load older entries'});
  fireEvent.click(screen.getByRole('button', {name: 'Load older entries'}));
  await waitFor(() => assert.equal(screen.getByRole('list', {name: 'Activity in this project'}).children.length, 2));
  assert.match(server.seen[1]!.path, /before=3/);
  assert.equal(screen.queryByRole('button', {name: 'Load older entries'}), null);
});

test('exporting fetches every page the filters select and hands over one CSV file, saying how many entries it holds', async () => {
  let step = 0;
  const downloads: {name: string; text: string}[] = [];
  const server = open(() => step++ === 0 ? {items: [entry(1)], next: null} : step === 2 ? {items: [entry(3), entry(2)], next: '2'} : {items: [entry(1)], next: null}, downloads);
  await screen.findByText('Ann Example');
  fireEvent.click(screen.getByRole('button', {name: 'Export CSV'}));
  await screen.findByText(/The file holds 3 entries/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0]?.name, 'activity-billing.csv');
  assert.equal(downloads[0]?.text.trim().split('\r\n').length, 4);
  assert.match(server.seen.at(-1)?.path ?? '', /limit=100/);
});

test('a refused ledger says why', async () => {
  open(problem(403, 'You do not have permission to do this', 'forbidden'));
  await screen.findByText(/You do not have permission/);
  assert.match(screen.getByRole('alert').textContent ?? '', /Problem\./);
});

test('arriving from a stored save filters to that action and marks the entry of that revision', async () => {
  const items = [entry(3, {action: 'values.saved', detail: {revision: 5, set: ['TOKEN']}}), entry(2, {action: 'values.saved', detail: {revision: 4}})];
  const server = fakeServer({['GET ' + base + '?limit=50&action=values.saved']: {items, next: null}});
  render(withServices(<Activity base={base} file="x.csv" label="Activity in this project" focus={{action: 'values.saved', revision: '5'}} />, {fetch: server.fetch}));
  await screen.findAllByText('values.saved');
  assert.equal((screen.getByLabelText('Action') as HTMLInputElement).value, 'values.saved');
  const rows = screen.getByRole('list', {name: 'Activity in this project'}).children;
  assert.match(rows[0]?.textContent ?? '', /The save you just made/);
  assert.doesNotMatch(rows[1]?.textContent ?? '', /The save you just made/);
});

test('the mark needs the same environment as well as the same revision', async () => {
  const items = [entry(3, {action: 'values.saved', subject: {kind: 'environment', id: 'staging'}, detail: {revision: 3}}), entry(2, {action: 'values.saved', subject: {kind: 'environment', id: 'production'}, detail: {revision: 3}})];
  const server = fakeServer({['GET ' + base + '?limit=50&action=values.saved']: {items, next: null}});
  render(withServices(<Activity base={base} file="x.csv" label="Activity in this project" focus={{action: 'values.saved', revision: '3', environment: 'production'}} />, {fetch: server.fetch}));
  await screen.findAllByText('values.saved');
  const rows = screen.getByRole('list', {name: 'Activity in this project'}).children;
  assert.doesNotMatch(rows[0]?.textContent ?? '', /The save you just made/);
  assert.match(rows[1]?.textContent ?? '', /The save you just made/);
});
