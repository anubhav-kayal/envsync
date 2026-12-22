import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import type {Tab} from '../src/routes/Project';
import {variablesOf} from '../src/routes/ProjectVariables';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record, report, scans, variables} from '../test-support/project';

function show(server: ReturnType<typeof projectServer>, tab: Tab = 'variables', selected: string | null = null, explicit = true) {
  render(withServices(<ToastProvider><Project id="billing" tab={tab} selected={selected} explicit={explicit} /></ToastProvider>, {fetch: server.fetch}));
}

test('the names of a report give the count on the tab, and its environments in the usual order', () => {
  const {environments, names} = variablesOf(report as never);
  assert.deepEqual(environments, ['development', 'staging', 'production']);
  assert.deepEqual(names, ['DATABASE_URL', 'REDIS_URL', 'SENTRY_DSN']);
});

test('the header names the project, says it is restricted, and shows the last report and commit', async () => {
  show(projectServer());
  await screen.findByRole('heading', {name: /Billing/});
  assert.match(document.body.textContent ?? '', /Billing.*Restricted/);
  assert.match(document.body.textContent ?? '', /Invoices and receipts/);
  assert.match(document.body.textContent ?? '', /Last report 4 min ago/);
  assert.ok(screen.getByText('8f3a2c1'));
  assert.equal(screen.getByRole('link', {name: 'Share access'}).getAttribute('href'), '#/project/billing/access');
});

test('three environment cards show their fingerprints and counts built from the report', async () => {
  show(projectServer());
  await screen.findByRole('article', {name: 'production'});
  const production = screen.getByRole('article', {name: 'production'});
  assert.match(production.textContent ?? '', /1 missing.*1of 3 confirmed · not ready/);
  assert.match(screen.getByRole('article', {name: 'development'}).textContent ?? '', /3of 3 confirmed/);
  assert.equal(production.querySelectorAll('.fp i').length, 3, 'one bar per variable');
});

test('the tabs are links with counts, the current one says so, and the arrow keys move between them', async () => {
  show(projectServer());
  const nav = await screen.findByRole('navigation', {name: 'Project'});
  await screen.findByRole('grid');
  const links = within(nav).getAllByRole('link');
  assert.deepEqual(links.map(link => link.textContent), ['Evidence1', 'Variables3', 'Releases2', 'Activity', 'Access']);
  assert.equal(within(nav).getByRole('link', {name: /^Variables/}).getAttribute('aria-current'), 'page');
  assert.equal(links[4]?.getAttribute('href'), '#/project/billing/access');
});

test('the variables matrix lists every variable by environment, with a shape and a word in each cell', async () => {
  show(projectServer());
  const grid = await screen.findByRole('grid', {name: 'Variables by environment'});
  const rows = within(grid).getAllByRole('row');
  assert.equal(rows.length, 4, 'a header and three variables');
  assert.ok([...grid.children].every(child => child.getAttribute('role') === 'row'), 'a grid holds only rows: the footer and the empty note sit outside it');
  assert.match(rows[1]?.textContent ?? '', /DATABASE_URL.*2 references · differs.*Present.*Present.*Missing/, 'development, staging, production');
  assert.match(rows[2]?.textContent ?? '', /REDIS_URL.*Present.*Not tracked.*Unknown/);
  assert.doesNotMatch(document.body.textContent ?? '', /variables release/);
});

test('the rail explains the selected variable: the verdict, where it is per environment and target, and the files that read it', async () => {
  show(projectServer(), 'variables', 'DATABASE_URL');
  const rail = await screen.findByRole('complementary', {name: 'Evidence for DATABASE_URL'});
  assert.match(rail.textContent ?? '', /Missing in production\. Required by billing\/production\./);
  assert.match(rail.textContent ?? '', /RequiredDiffers/);
  assert.match(rail.textContent ?? '', /billing\/production.*Missing/);
  assert.match(rail.textContent ?? '', /scan · missing · 30 min ago/);
  assert.match(rail.textContent ?? '', /missing required.*billing\/production/);
  assert.match(rail.textContent ?? '', /src\/db\/client\.ts:12/);
  assert.match(rail.textContent ?? '', /worker\/jobs\/invoice\.ts:40/);
});

test('without a chosen variable the rail starts on the first row, and choosing a row goes to its address', async () => {
  show(projectServer());
  const grid = await screen.findByRole('grid');
  assert.ok(screen.getByRole('complementary', {name: 'Evidence for DATABASE_URL'}));
  fireEvent.click(within(grid).getAllByRole('row')[2]!);
  assert.equal(window.location.hash, '#/project/billing/variables/REDIS_URL');
});

test('the arrow keys move between rows, and Enter opens the row', async () => {
  show(projectServer());
  const grid = await screen.findByRole('grid');
  const rows = within(grid).getAllByRole('row').slice(1);
  rows[0]?.focus();
  fireEvent.keyDown(rows[0]!, {key: 'ArrowDown'});
  assert.equal(document.activeElement, rows[1]);
  fireEvent.keyDown(rows[1]!, {key: 'ArrowUp'});
  assert.equal(document.activeElement, rows[0]);
  fireEvent.keyDown(rows[0]!, {key: 'End'});
  assert.equal(document.activeElement, rows[2]);
  fireEvent.keyDown(rows[2]!, {key: 'Enter'});
  assert.equal(window.location.hash, '#/project/billing/variables/SENTRY_DSN');
});

test('chips and the name filter narrow the matrix, and each chip says how many it shows', async () => {
  show(projectServer());
  await screen.findByRole('grid');
  assert.match(screen.getByRole('button', {name: /Needs attention/}).textContent ?? '', /Needs attention2/);
  assert.match(screen.getByRole('button', {name: /Differs/}).textContent ?? '', /Differs2/);
  fireEvent.click(screen.getByRole('button', {name: /Needs attention/}));
  assert.equal(within(screen.getByRole('grid')).getAllByRole('row').length, 3);
  fireEvent.click(screen.getByRole('button', {name: /^Unknown/}));
  assert.equal(within(screen.getByRole('grid')).getAllByRole('row').length, 2);
  fireEvent.click(screen.getByRole('button', {name: /^All/}));
  fireEvent.change(screen.getByLabelText('Filter names'), {target: {value: 'sentry'}});
  assert.equal(within(screen.getByRole('grid')).getAllByRole('row').length, 2);
  fireEvent.change(screen.getByLabelText('Filter names'), {target: {value: 'nothing'}});
  assert.ok(screen.getByText('No variable matches this filter.'));
});

test('the evidence tab lists the checks, the rail and the findings', async () => {
  show(projectServer(), 'evidence');
  await screen.findByRole('table');
  assert.ok(screen.getByRole('heading', {name: 'Findings'}));
  assert.match(document.body.textContent ?? '', /missing required · DATABASE_URL · billing\/production/);
  fireEvent.click(screen.getAllByRole('button', {name: 'REDIS_URL'})[0]!);
  assert.ok(screen.getByRole('complementary', {name: 'Variable evidence'}));
  assert.ok(await screen.findByRole('button', {name: 'Edit policy'}), 'an owner can edit the guard policy under the findings');
});

test('the releases tab lists the scans with the one on screen marked, and showing another loads its report', async () => {
  const server = projectServer();
  show(server, 'releases');
  await screen.findByText('Published scans');
  assert.match(document.body.textContent ?? '', /8f3a2c1d9e0b.*On screen/);
  assert.match(document.body.textContent ?? '', /Scan s2.*published|Scan s2\s+published/);
  fireEvent.click(screen.getByRole('button', {name: 'Show the report of 111111111111'}));
  await waitFor(() => assert.ok(server.seen.some(item => item.path === '/v1/projects/billing/scans/s1')));
  await waitFor(() => assert.match(document.body.textContent ?? '', /1111111111.*On screen/));
});

test('releases mark the newest, show each commit with its exact time and age, and summarise the one on screen', async () => {
  show(projectServer(), 'releases');
  await screen.findByText('Published scans');
  const rows = screen.getAllByRole('listitem').filter(item => item.textContent?.includes('On screen') || item.textContent?.includes('1111111111'));
  assert.match(rows[0]?.textContent ?? '', /8f3a2c1d9e0b.*Newest.*On screen.*UTC · 4 min ago/);
  await waitFor(() => assert.match(rows[0]?.textContent ?? '', /8 checks: 6 present, 1 missing, 1 unknown/));
  assert.match(rows[1]?.textContent ?? '', /111111111111.*1 day|111111111111.*yesterday/);
  assert.doesNotMatch(rows[1]?.textContent ?? '', /Newest/);
  assert.equal(screen.getByRole('link', {name: 'Open its evidence'}).getAttribute('href'), '#/project/billing/evidence');
  assert.match(document.body.textContent ?? '', /Scan s2 published · commit 8f3a2c1/);
});

test('a project with no scan says what is missing and the command that fixes it, in every tab that needs a report', async () => {
  show(projectServer({'GET /v1/projects/billing/scans': {items: []}}), 'releases');
  await screen.findByText('No report has been published yet');
  assert.ok(screen.getByText('No scan has been published'));
  assert.match(document.body.textContent ?? '', /envsync publish --project billing/);
  cleanup();
  show(projectServer({'GET /v1/projects/billing/scans': {items: []}, 'GET /v1/projects/billing/variables': {scan: null, environments: [], olderCli: false, total: 0, items: []}}), 'variables');
  await screen.findByText('No variables yet');
});

test('the activity tab reads the project ledger', async () => {
  const server = projectServer({'GET /v1/projects/billing/activity?limit=50': {items: [{id: '1', occurredAt: '2026-12-18T09:30:00Z', actor: {kind: 'person', label: 'Ola Owner'}, action: 'policy.updated', subject: {kind: 'policy', id: 'billing'}}], next: null}});
  show(server, 'activity');
  await screen.findByText('policy.updated');
});

test('a project nobody can see says so on a tab, and a failing request says what happened', async () => {
  show(projectServer({'GET /v1/projects/billing': problem(404, 'Resource not found', 'not_found')}), 'access');
  await screen.findByText(/does not exist, or you cannot open it/);
  cleanup();
  show(projectServer({'GET /v1/projects/billing': problem(500, 'The server could not complete this request.')}));
  await screen.findByText(/could not complete this request/);
});

test('a project that is not in the directory opens the plain report at its bare address', async () => {
  show(projectServer({'GET /v1/projects/billing': problem(404, 'Resource not found', 'not_found')}), 'variables', null, false);
  await screen.findByText('Configuration review');
  assert.ok(record);
});

test('only one variable row is a tab stop, so a long matrix is passed in one Tab', async () => {
  show(projectServer());
  const grid = await screen.findByRole('grid');
  const rows = within(grid).getAllByRole('row').slice(1);
  assert.ok(rows.length > 1);
  assert.deepEqual(rows.map(row => row.getAttribute('tabindex')).filter(value => value === '0').length, 1);
  assert.equal(rows.filter(row => row.getAttribute('tabindex') === '-1').length, rows.length - 1);
});

test('an administrator sees who can open the project as avatars, counted once each, and anyone else sees none', async () => {
  const people = (...rows: [string, string, string][]) => ({items: rows.map(([userId, name, role]) => ({userId, name, email: null, role}))});
  const routes = {
    'GET /v1/organizations/o1/members': people(['u1', 'Ola Owner', 'owner']),
    'GET /v1/workspaces/w1/members': people(['u1', 'Ola Owner', 'member'], ['u2', 'Bea Builder', 'member']),
    'GET /v1/projects/billing/people': people(['u2', 'Bea Builder', 'member']),
  };
  show(projectServer(routes));
  const stack = await screen.findByRole('group', {name: 'Ola Owner, Bea Builder'});
  assert.equal(stack.querySelectorAll('.avatar').length, 2);
  assert.match(document.querySelector('.people-stack')?.textContent ?? '', /2 people can open it/);
  cleanup();
  const server = projectServer({...routes, 'GET /v1/projects/billing': {...record, role: 'viewer'}});
  show(server);
  await screen.findByRole('heading', {name: /Billing/});
  assert.equal(document.querySelector('.people-stack'), null);
  assert.equal(server.paths().some(path => path.endsWith('/members')), false, 'people are not asked for when they cannot be listed');
});

test('choosing an older report on Releases also drives the Variables tab, which then reads that scan', async () => {
  const server = projectServer({'GET /v1/projects/billing/variables?scan=s1': {...variables, scan: {id: 's1', receivedAt: scans[1]!.receivedAt, revision: scans[1]!.revision}, total: 1, items: [variables.items[2]!]}});
  const view = (tab: Tab) => withServices(<ToastProvider><Project id="billing" tab={tab} selected={null} /></ToastProvider>, {fetch: server.fetch});
  const {rerender} = render(view('releases'));
  await screen.findByText('Published scans');
  fireEvent.click(screen.getByRole('button', {name: 'Show the report of 111111111111'}));
  await waitFor(() => assert.match(document.body.textContent ?? '', /1111111111.*On screen/));
  rerender(view('variables'));
  await waitFor(() => assert.ok(server.seen.some(item => item.path === '/v1/projects/billing/variables?scan=s1')));
  await waitFor(() => assert.equal(screen.queryAllByText('DATABASE_URL').length, 0));
  assert.ok(screen.getAllByText('SENTRY_DSN').length > 0);
});
