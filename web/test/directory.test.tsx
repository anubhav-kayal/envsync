import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Directory} from '../src/routes/Directory';
import {summarize} from '../src/routes/DirectoryParts';
import {readinessOf} from '../src/readiness';
import {acme, checks, directoryServer} from '../test-support/directory';
import {memoryStorage, problem, withServices} from '../test-support/fake';

function open(server: ReturnType<typeof directoryServer>, options: {address?: string | null; storage?: ReturnType<typeof memoryStorage>; names?: (string | null)[]} = {}) {
  const storage = options.storage ?? memoryStorage();
  render(withServices(<ToastProvider><Directory address={options.address ?? null} onOrganization={name => options.names?.push(name)} /></ToastProvider>, {fetch: server.fetch, storage}));
  return storage;
}
/** The page has loaded once its subline says who you are. */
const loaded = () => screen.findByText(/you are an? /);
const rowsOf = () => screen.getAllByRole('link').filter(link => link.classList.contains('prow'));

test('the directory lists workspaces and projects, the least ready first, each with a shape and a word', async () => {
  const names: (string | null)[] = [];
  open(directoryServer(), {names});
  await loaded();
  assert.match(document.body.textContent ?? '', /Acme Sample · 3 projects in 2 workspaces · you are an owner/);
  assert.doesNotMatch(document.body.textContent ?? '', /\b(false|undefined|null)\b/);
  const payments = screen.getByRole('region', {name: 'Payments'});
  const [first, second] = within(payments).getAllByRole('link');
  assert.match(first?.textContent ?? '', /Billing.*Restricted.*Invoices.*2 missing in production/);
  assert.match(second?.textContent ?? '', /Ledger.*Ready/);
  assert.equal(first?.getAttribute('href'), '#/project/broken');
  assert.match(within(screen.getByRole('region', {name: 'Platform'})).getByRole('link').textContent ?? '', /Gateway.*No report yet/);
  assert.equal(first?.querySelectorAll('.fp.mini').length, 1, 'a mini strip for the one environment reported');
  assert.equal(first?.querySelector('.envs')?.getAttribute('aria-hidden'), 'true', 'the strips are decoration; the words carry the meaning');
  assert.match(first?.textContent ?? '', /4 min ago/);
  assert.deepEqual(names, ['Acme Sample']);
});

test('one sentence says what needs attention, and the chips filter with counts', async () => {
  open(directoryServer());
  await loaded();
  assert.match(document.querySelector('.summary')?.textContent ?? '', /1 project is not ready\. Billing is missing 2 variables; Gateway has not reported yet\./);
  const all = screen.getByRole('button', {name: /^All/});
  assert.equal(all.getAttribute('aria-pressed'), 'true');
  assert.match(all.textContent ?? '', /3/);
  fireEvent.click(screen.getByRole('button', {name: /^Not ready/}));
  assert.deepEqual(rowsOf().map(link => link.querySelector('b')?.firstChild?.textContent), ['Billing']);
  assert.equal(screen.queryByRole('region', {name: 'Platform'}), null, 'a group with nothing to show is left out while filtering');
  fireEvent.click(screen.getByRole('button', {name: /^No report/}));
  assert.deepEqual(rowsOf().map(link => link.querySelector('b')?.firstChild?.textContent), ['Gateway']);
});

test('the summary sentence covers an empty directory, a ready one and one that only lacks reports', () => {
  const row = (name: string, report: ReturnType<typeof checks> | null) => ({project: {id: name, name, description: '', restricted: false}, workspace: {id: 'w', name: 'W', description: '', role: 'owner'}, ready: readinessOf(report)});
  assert.equal(summarize([]).bold, 'No projects yet.');
  assert.deepEqual([summarize([row('A', checks('present'))]).kind, summarize([row('A', checks('present'))]).bold], ['ok', 'Every project is ready.']);
  const quiet = summarize([row('A', null), row('B', null), row('C', null)]);
  assert.deepEqual([quiet.kind, quiet.bold, quiet.rest], ['unk', '3 projects have not reported.', 'A and B and 1 more have not reported yet.']);
});

test('a project whose report cannot be read is shown as having none, and the rest still load', async () => {
  open(directoryServer({'GET /v1/projects/ready/scans': problem(500, 'The server could not complete this request.')}));
  const payments = await screen.findByRole('region', {name: 'Payments'});
  assert.match(within(payments).getByRole('link', {name: /Ledger/}).textContent ?? '', /No report yet/);
  assert.match(payments.textContent ?? '', /2 missing/);
});

test('the organization in the address is shown, and the last one used is remembered', async () => {
  const zeta = {id: 'o2', address: 'zeta', name: 'Zeta Sample', role: 'member'};
  const server = directoryServer({'GET /v1/organizations/o2/workspaces': {items: []}}, [acme, zeta]);
  const storage = open(server, {address: 'zeta'});
  await screen.findByText(/This organization has no workspace you can open yet/);
  assert.match(document.body.textContent ?? '', /Zeta Sample · 0 projects in 0 workspaces · you are a member/);
  assert.equal(storage.map.get('envsync-organization'), 'zeta');
  assert.deepEqual(screen.getAllByRole('link', {name: /Sample$/}).map(link => link.getAttribute('href')), ['#/org/acme', '#/org/zeta'], 'with two organizations they can be chosen');
  cleanup();
});

test('with no address the last organization used opens', async () => {
  const zeta = {id: 'o2', address: 'zeta', name: 'Zeta Sample', role: 'member'};
  open(directoryServer({'GET /v1/organizations/o2/workspaces': {items: []}}, [acme, zeta]), {storage: memoryStorage({'envsync-organization': 'zeta'})});
  await screen.findByText(/This organization has no workspace you can open yet/);
  assert.match(document.body.textContent ?? '', /Zeta Sample/);
});

test('a directory that fails to load says so, and a person with no organization is offered to start one', async () => {
  open(directoryServer({'GET /v1/organizations': problem(500, 'The server could not complete this request.')}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /could not complete this request/);
  cleanup();
  open(directoryServer({'GET /v1/organizations': {items: []}}));
  assert.ok(await screen.findByRole('heading', {level: 1, name: 'Start or join'}));
});

test('only those who may add see the buttons to add a workspace and a project', async () => {
  const server = directoryServer({
    'GET /v1/organizations': {items: [{...acme, role: 'member'}]},
    'GET /v1/organizations/o1/workspaces': {items: [{id: 'w1', name: 'Payments', description: '', role: 'consumer'}]},
    'GET /v1/workspaces/w1/projects': {items: []},
  });
  open(server);
  await loaded();
  assert.equal(screen.queryByRole('button', {name: 'New project'}), null);
  assert.equal(screen.queryByRole('button', {name: 'New workspace'}), null);
  assert.equal(screen.queryByRole('button', {name: 'Add project'}), null);
  assert.equal(screen.queryByRole('link', {name: 'Activity'}), null, 'activity is for administrators');
  assert.ok(screen.getByRole('link', {name: 'People'}));
});

test('New project opens a sheet, adds the project to the chosen workspace and opens it', async () => {
  const server = directoryServer({'POST /v1/workspaces/w2/projects': {id: 'edge'}});
  open(server);
  await loaded();
  const opener = screen.getByRole('button', {name: 'New project'});
  fireEvent.click(opener);
  const sheet = screen.getByRole('dialog', {name: 'New project'});
  fireEvent.change(within(sheet).getByLabelText('Workspace'), {target: {value: 'w2'}});
  fireEvent.change(within(sheet).getByLabelText('Project name'), {target: {value: ' Edge '}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Add project'}));
  await waitFor(() => assert.equal(window.location.hash, '#/project/edge'));
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {name: 'Edge'});
  assert.equal(screen.queryByRole('dialog'), null);
});

test('Add project on a group preselects that workspace, and Escape closes the sheet', async () => {
  const server = directoryServer({'POST /v1/workspaces/w2/projects': {id: 'edge'}});
  open(server);
  const platform = await screen.findByRole('region', {name: 'Platform'});
  fireEvent.click(within(platform).getByRole('button', {name: 'Add project'}));
  assert.equal((screen.getByLabelText('Workspace') as HTMLSelectElement).value, 'w2');
  fireEvent.keyDown(screen.getByRole('dialog'), {key: 'Escape'});
  assert.equal(screen.queryByRole('dialog'), null);
});

test('a refused new project says why inside the sheet and keeps it open', async () => {
  open(directoryServer({'POST /v1/workspaces/w1/projects': problem(409, 'A project with that name already exists.')}));
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'New project'}));
  fireEvent.change(screen.getByLabelText('Project name'), {target: {value: 'Billing'}});
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Add project'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /already exists/);
  assert.ok(screen.getByRole('dialog', {name: 'New project'}));
});

test('New workspace adds one, reloads the directory and says so in a notice', async () => {
  let added = false;
  const server = directoryServer({'POST /v1/organizations/o1/workspaces': () => { added = true; return {id: 'w3'}; }});
  open(server);
  await loaded();
  fireEvent.click(screen.getByRole('button', {name: 'New workspace'}));
  fireEvent.change(screen.getByLabelText('Workspace name'), {target: {value: ' Data '}});
  fireEvent.change(screen.getByLabelText('Description'), {target: {value: ' Pipelines '}});
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Add workspace'}));
  await waitFor(() => assert.equal(added, true));
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {name: 'Data', description: 'Pipelines'});
  await screen.findByText('Workspace Data added.');
  assert.equal(server.seen.filter(item => item.path === '/v1/organizations').length, 2, 'the directory was read again');
});

test('a mini fingerprint fills its column, so its width does not depend on the number of variables', async () => {
  const {readFile} = await import('node:fs/promises');
  const css = await readFile('web/src/styles/pages.css', 'utf8');
  assert.match(css, /\.envs \{ display: flex; flex-direction: column; align-items: stretch;/, 'lines stretch to the column instead of shrinking to their bars');
  assert.match(css, /\.env-line \.fp\.mini \{[^}]*width: 100%;[^}]*min-width: 0;/);
  assert.match(css, /\.env-line \.fp\.mini i \{ min-width: 0; \}/);
  assert.match(css, /grid-template-columns: 34px minmax\(0, 1fr\)/, 'the label is fixed and the strip takes the rest');
});

test('each project row shows an avatar stack of the people who can open it, with everyone named for a screen reader', async () => {
  open(directoryServer({'GET /v1/me/project-people': {items: [
    {project: 'broken', names: ['Ola Owner', 'Sam Sample', 'Tess Tester', 'Uma Unit'], count: 6},
    {project: 'ready', names: ['Ola Owner'], count: 1},
    {project: 'elsewhere', names: ['Not Shown'], count: 1},
  ], truncated: false}}));
  await loaded();
  const billing = await screen.findByRole('group', {name: 'Ola Owner, Sam Sample, Tess Tester, Uma Unit and 2 more'});
  assert.equal(within(billing).getAllByRole('img').length, 3, 'three avatars, then the rest as a count');
  assert.match(billing.textContent ?? '', /\+3/);
  assert.ok(screen.getByRole('group', {name: 'Ola Owner'}));
  assert.equal(screen.queryByText('Not Shown'), null);
  assert.equal(document.body.textContent?.includes('Not Shown'), false, 'a person of a project that is not listed is never drawn');
  const gateway = rowsOf().find(link => /Gateway/.test(link.textContent ?? ''))!;
  assert.equal(gateway.querySelectorAll('.stack').length, 0, 'a project with nobody listed has no stack');
});

test('when the people cannot be read the rows still load, without avatars', async () => {
  open(directoryServer({'GET /v1/me/project-people': problem(500, 'Could not be read')}));
  await loaded();
  assert.equal(rowsOf().length, 3);
  assert.equal(document.querySelectorAll('.prow .stack').length, 0);
});
