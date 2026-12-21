import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const env = (slug: string, name: string, keys: number) => ({slug, name, position: 0, revision: 3, updatedAt: new Date(Date.now() - 120000).toISOString(), updatedBy: 'u1', targets: [], keys});
const base = 'GET /v1/projects/billing/environments';

function show(server: ReturnType<typeof projectServer>) {
  render(withServices(<ToastProvider><Project id="billing" tab="values" selected={null} /></ToastProvider>, {fetch: server.fetch}));
}

test('a server with no vault shows no Values tab and says so at that address', async () => {
  show(projectServer());
  const nav = await screen.findByRole('navigation', {name: 'Project'});
  await screen.findByRole('heading', {name: /Billing/});
  assert.equal(within(nav).queryByRole('link', {name: /^Values/}), null);
  assert.match(document.body.textContent ?? '', /keeps no stored values/);
});

test('the Values tab lists each environment with its name count, and no value', async () => {
  show(projectServer({[base]: {items: [env('development', 'development', 4), env('production', 'production', 1)]}}));
  const list = await screen.findByRole('list');
  assert.match(list.textContent ?? '', /development.*4 names · saved 2 min ago/);
  assert.match(list.textContent ?? '', /production.*1 name · saved/);
  assert.equal(within(screen.getByRole('navigation', {name: 'Project'})).getByRole('link', {name: /^Values/}).getAttribute('aria-current'), 'page');
});

test('a viewer sees the environments and no controls', async () => {
  const server = projectServer({[base]: {items: [env('development', 'development', 4)]}, 'GET /v1/projects/billing': {...record, role: 'viewer'}});
  show(server);
  await screen.findByRole('list');
  assert.equal(screen.queryByRole('button', {name: /Rename|Delete|New environment/}), null);
});

test('a new environment is made from a name in a sheet, and the list is read again', async () => {
  let items = [env('development', 'development', 4)];
  const server = projectServer({[base]: () => ({items}), 'POST /v1/projects/billing/environments': (body: unknown) => { items = [...items, env('qa', (body as {name: string}).name, 0)]; return env('qa', 'QA', 0); }});
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: 'New environment'}));
  fireEvent.change(await screen.findByLabelText('Name'), {target: {value: 'QA'}});
  fireEvent.click(screen.getByRole('button', {name: 'Make environment'}));
  await waitFor(() => assert.match(document.body.textContent ?? '', /Environment made\./));
  assert.deepEqual(server.seen.find(call => call.method === 'POST')?.body, {name: 'QA'});
  await waitFor(() => assert.ok(screen.getAllByRole('listitem').some(item => /QA/.test(item.textContent ?? ''))));
});

test('with none, the usual three are ticked and each can be left out', async () => {
  const server = projectServer({[base]: {items: []}, 'POST /v1/projects/billing/environments': {ok: true}});
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: 'Set up environments'}));
  const boxes = (await screen.findAllByRole('checkbox')) as HTMLInputElement[];
  assert.deepEqual(boxes.map(box => box.checked), [true, true, true]);
  fireEvent.click(boxes[1]!);
  fireEvent.click(screen.getByRole('button', {name: 'Make environments'}));
  await waitFor(() => assert.equal(server.seen.filter(call => call.method === 'POST').length, 2));
  assert.deepEqual(server.seen.filter(call => call.method === 'POST').map(call => (call.body as {name: string}).name), ['development', 'production']);
});

test('rename sends only the name; delete needs the name typed and says what goes with it', async () => {
  const server = projectServer({[base]: {items: [env('development', 'development', 4)]}, 'PATCH /v1/projects/billing/environments/development': env('development', 'dev', 4), 'DELETE /v1/projects/billing/environments/development': {ok: true}});
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: 'Rename development'}));
  fireEvent.change(await screen.findByLabelText('Name'), {target: {value: 'dev'}});
  fireEvent.click(screen.getByRole('button', {name: 'Rename'}));
  await waitFor(() => assert.deepEqual(server.seen.find(call => call.method === 'PATCH')?.body, {name: 'dev'}));
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  fireEvent.click(screen.getByRole('button', {name: 'Delete development'}));
  const confirm = await screen.findByLabelText('Type development to confirm');
  assert.match(document.body.textContent ?? '', /deleted for good/);
  const sheet = () => within(document.querySelector('.sheet') as HTMLElement);
  fireEvent.click(sheet().getByRole('button', {name: 'Delete development'}));
  await screen.findByText(/Type the name exactly/);
  assert.equal(server.seen.some(call => call.method === 'DELETE'), false, 'nothing is sent until the name is typed');
  fireEvent.change(confirm, {target: {value: 'development'}});
  fireEvent.click(sheet().getByRole('button', {name: 'Delete development'}));
  await waitFor(() => assert.ok(server.seen.some(call => call.method === 'DELETE')));
});

test('a refusal such as the limit is said in the sheet and the sheet stays open', async () => {
  const server = projectServer({[base]: {items: [env('development', 'development', 4)]}, 'POST /v1/projects/billing/environments': problem(409, 'A project has at most 20 environments', 'environment_limit')});
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: 'New environment'}));
  fireEvent.change(await screen.findByLabelText('Name'), {target: {value: 'QA'}});
  fireEvent.click(screen.getByRole('button', {name: 'Make environment'}));
  await screen.findByText(/at most 20 environments/);
  assert.ok(screen.getByLabelText('Name'));
  cleanup();
});

test('targets are chosen from the latest report when making and editing an environment, and a taken one is explained', async () => {
  const report = {checks: [{key: 'DATABASE_URL', target: 'web/production', scope: 'web', status: 'absent', evidence: []}, {key: 'DATABASE_URL', target: 'worker/production', scope: 'worker', status: 'absent', evidence: []}], findings: []};
  const server = projectServer({
    [base]: {items: [{...env('production', 'production', 1), targets: ['web/production']}]},
    'GET /v1/projects/billing/scans/s2': report,
    'POST /v1/projects/billing/environments': () => problem(409, 'A target belongs to another environment', 'target_taken'),
    'PATCH /v1/projects/billing/environments/production': {ok: true},
  });
  show(server);
  assert.match((await screen.findByRole('list')).textContent ?? '', /targets web\/production/);
  fireEvent.click(await screen.findByRole('button', {name: 'New environment'}));
  const web = await screen.findByLabelText(/web\/production/);
  assert.match(document.body.textContent ?? '', /Used by production/);
  fireEvent.click(web);
  assert.doesNotMatch(document.body.textContent ?? '', /Different scopes/);
  fireEvent.click(screen.getByLabelText(/worker\/production/));
  assert.match(document.body.textContent ?? '', /Different scopes/);
  fireEvent.change(screen.getByLabelText('Name'), {target: {value: 'eu'}});
  fireEvent.click(screen.getByRole('button', {name: 'Make environment'}));
  await waitFor(() => assert.match(document.body.textContent ?? '', /A target belongs to another environment/));
  assert.deepEqual(server.seen.find(call => call.method === 'POST')?.body, {name: 'eu', targets: ['web/production', 'worker/production']});
  fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  fireEvent.click(screen.getByRole('button', {name: 'Targets of production'}));
  fireEvent.click(await screen.findByLabelText(/worker\/production/));
  fireEvent.click(screen.getByRole('button', {name: 'Save targets'}));
  await waitFor(() => assert.deepEqual(server.seen.find(call => call.method === 'PATCH')?.body, {targets: ['web/production', 'worker/production']}));
});
