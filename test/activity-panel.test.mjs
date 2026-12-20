import assert from 'node:assert/strict';
import test from 'node:test';
import {flush, launch, problem} from '../test-support/dom-stub.mjs';
import {acme, signedIn} from '../test-support/signed-in-page.mjs';
import {csvCell, toCsv} from '../src/server/web/activity.js';

const entry = (id, extra = {}) => ({
  id: String(id), occurredAt: '2026-12-18T09:30:00Z', actor: {kind: 'person', id: 'u1', label: 'Ann Example'}, action: 'policy.updated',
  subject: {kind: 'policy', id: 'billing'}, detail: {from: 1, to: 2, changed: ['DATABASE_URL']}, address: '192.0.2.7', ...extra,
});
const page = (answer, extra = {}) => signedIn({'GET /v1/projects/billing/activity': answer, ...extra});
const open = async (server, hash = '#/project/billing/activity') => {
  const shown = await launch(server.request, {hash});
  await flush();
  await flush();
  return shown;
};
const form = get => get('desk').find(node => node.tagName === 'form');
const activityCalls = server => server.calls.filter(call => call.path.startsWith('/v1/projects/billing/activity'));

test('a CSV cell is quoted, and text a spreadsheet would run as a formula is made plain', () => {
  assert.equal(csvCell('plain'), '"plain"');
  assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(csvCell('=HYPERLINK("http://example.test")'), '"\'=HYPERLINK(""http://example.test"")"');
  assert.equal(csvCell('+1'), '"\'+1"');
  assert.equal(csvCell('-2'), '"\'-2"');
  assert.equal(csvCell('@sum'), '"\'@sum"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell({a: 1}), '"{""a"":1}"');
});

test('the CSV has a header and one line per entry, ending in a line break', () => {
  const text = toCsv([entry(2, {address: undefined}), entry(1, {subject: {kind: 'policy', id: 'billing', label: '=bad'}})]);
  const lines = text.split('\r\n');
  assert.equal(lines[0], '"id","time","actor_kind","actor","action","subject_kind","subject","address","detail"');
  assert.match(lines[1], /^"2","2026-12-18T09:30:00Z","person","Ann Example","policy.updated","policy","billing","",/);
  assert.match(lines[2], /"'=bad"/);
  assert.equal(lines.length, 4);
  assert.equal(lines[3], '');
});

test('the ledger lists entries with exact time, who, what, about and from where, under the Activity tab', async () => {
  const {get} = await open(page({items: [entry(2), entry(1, {actor: {kind: 'file_credential', id: 'writer', label: 'writer credential'}, action: 'scan.published', address: undefined})], next: null}));
  const text = get('desk').text();
  assert.equal(get('project-nav').all(node => node.getAttribute('aria-current') === 'page')[0].text(), 'Activity');
  assert.match(text, /2026-12-18 09:30 UTC[\s\S]*Ann Example[\s\S]*A person[\s\S]*policy\.updated[\s\S]*billing[\s\S]*192\.0\.2\.7/);
  assert.match(text, /writer credential[\s\S]*A file credential[\s\S]*scan\.published[\s\S]*–/);
});

test('filters are sent as the server reads them, a date alone covers its whole day', async () => {
  const server = page({items: [], next: null});
  const {get} = await open(server);
  assert.match(get('desk').text(), /No activity matches these filters/);
  const filters = form(get);
  filters.field('action').value = ' policy.updated ';
  filters.field('actor').value = 'person';
  filters.field('since').value = '2026-12-01';
  filters.field('until').value = '2026-12-18';
  filters.trigger('submit');
  await flush();
  const sent = new URLSearchParams(activityCalls(server).at(-1).path.split('?')[1]);
  assert.deepEqual(Object.fromEntries(sent), {limit: '50', action: 'policy.updated', actor: 'person', since: '2026-12-01', until: '2026-12-18T23:59:59Z'});
});

test('older entries are added below the first page with the cursor the server gave', async () => {
  let step = 0;
  const paged = page(() => step++ === 0 ? {items: [entry(3)], next: '3'} : {items: [entry(2)], next: null});
  const {get} = await open(paged);
  assert.equal(get('desk').action(/Load older entries/).hidden, false);
  get('desk').action(/Load older entries/).trigger('click');
  await flush();
  assert.match(activityCalls(paged).at(-1).path, /before=3/);
  assert.equal(get('desk').all(node => node.tagName === 'tr').length, 3, 'a header row and both entries');
  assert.equal(get('desk').action(/Load older entries/).hidden, true);
});

test('exporting fetches every page the filters select and hands over one CSV file', async () => {
  let step = 0;
  const server = page(() => step++ === 0 ? {items: [entry(1)], next: null} : step === 2 ? {items: [entry(3), entry(2)], next: '2'} : {items: [entry(1)], next: null});
  const {get, downloads} = await open(server);
  get('desk').action(/Export CSV/).trigger('click');
  await flush();
  await flush();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'activity-billing.csv');
  assert.equal(downloads[0].text.trim().split('\r\n').length, 4, 'a header and three entries');
  assert.match(activityCalls(server).at(-1).path, /limit=100/);
  assert.match(get('desk').text(), /Done\.\s+The file holds 3 entries/);
});

test('a refused ledger says why and offers no entries', async () => {
  const {get} = await open(page(problem(403, 'You do not have permission to do this', 'forbidden')));
  assert.match(get('desk').text(), /Problem\.\s+You do not have permission/);
});

const record = (answer, org = acme) => signedIn({'GET /v1/organizations/o1/activity': answer}, [org]);
const recordCalls = server => server.calls.filter(call => call.path.startsWith('/v1/organizations/o1/activity'));

test('an administrator reads what the organization recorded, filters it and exports it under its own name', async () => {
  const server = record({items: [entry(2, {action: 'member.removed', subject: {kind: 'organization', id: 'o1', label: 'Acme Sample'}, detail: {user: 'u9'}}), entry(1, {action: 'organization.created'})], next: null});
  const {get, downloads} = await open(server, '#/org/acme/activity');
  const text = get('desk').text();
  assert.match(text, /Activity · Acme Sample/);
  assert.match(text, /member\.removed[\s\S]*Acme Sample[\s\S]*organization\.created/);
  assert.equal(get('project-nav').hidden, true, 'it is not a project page');
  const filters = form(get);
  filters.field('action').value = 'member.removed';
  filters.trigger('submit');
  await flush();
  assert.equal(new URLSearchParams(recordCalls(server).at(-1).path.split('?')[1]).get('action'), 'member.removed');
  get('desk').action(/Export CSV/).trigger('click');
  await flush();
  await flush();
  assert.equal(downloads[0].name, 'activity-acme.csv');
});

test('a plain member is told the record is for administrators and nothing is requested', async () => {
  const server = record({items: [], next: null}, {...acme, role: 'member'});
  const {get} = await open(server, '#/org/acme/activity');
  assert.match(get('desk').text(), /Only administrators see the record of an organization/);
  assert.equal(recordCalls(server).length, 0);
});

test('an unknown organization and a refused record are said plainly, and the directory links the record for administrators only', async () => {
  const lost = await open(record({items: [], next: null}), '#/org/nowhere/activity');
  assert.match(lost.get('desk').text(), /does not exist, or you are not in it/);
  const refused = await open(record(problem(403, 'You do not have permission to do this', 'forbidden')), '#/org/acme/activity');
  assert.match(refused.get('desk').text(), /Problem\.\s+You do not have permission/);
  const admin = await open(record({items: [], next: null}), '#/org/acme');
  assert.ok(admin.get('desk').find(node => node.tagName === 'a' && node.href === '#/org/acme/activity'));
  const member = await open(record({items: [], next: null}, {...acme, role: 'member'}), '#/org/acme');
  assert.equal(member.get('desk').find(node => node.tagName === 'a' && node.href === '#/org/acme/activity'), undefined);
});
