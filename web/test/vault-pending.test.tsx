import {act, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const stored = 'canary-s0m3st0r3';
const typed = 'canary-t9p3dv4l';
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const values = 'GET /v1/projects/billing/environments/staging/values?format=json';

function show(extra: Record<string, unknown> = {}, role = 'owner') {
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: ['TOKEN', 'API_KEY']},
    [values]: {revision: 4, values: {TOKEN: stored, API_KEY: stored + '2'}},
    ...extra,
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const rail = () => screen.getByRole('complementary', {name: 'Pending edits in staging'});
const row = (name: string) => screen.getByText(name, {selector: '.vlist .lane-name'}).closest('.vrow') as HTMLElement;
const sheet = () => within(document.querySelector('.sheet') as HTMLElement);

async function edit(name: string, value: string) {
  fireEvent.click(await screen.findByRole('button', {name: 'Edit the value in ' + name}));
  fireEvent.change(await screen.findByLabelText('Value'), {target: {value}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await settle();
  assert.equal(screen.queryByRole('dialog'), null);
}

test('a hidden value is edited without being read, and the rail counts the edit by name only', async () => {
  const server = show();
  await screen.findByText('TOKEN');
  await edit('TOKEN', typed);
  assert.ok(!server.paths().includes(values), 'nothing was read to edit it');
  assert.match(rail().textContent ?? '', /1 edit in staging, not stored yet/);
  assert.match(rail().textContent ?? '', /TOKEN.*To be changed/);
  assert.ok(!rail().textContent?.includes(typed), 'the rail never holds a value');
  assert.match(row('TOKEN').textContent ?? '', /Edited/);
});

test('an added variable can be multi-line, is named in the rail as added, and a bad or taken name is refused', async () => {
  show();
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Add variable'}));
  fireEvent.change(await screen.findByLabelText('Name'), {target: {value: '1bad'}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await screen.findByText(/Use a name that starts with a letter/);
  fireEvent.change(screen.getByLabelText('Name'), {target: {value: 'TOKEN'}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await screen.findByText(/in this environment already/);
  fireEvent.change(screen.getByLabelText('Name'), {target: {value: 'PEM_KEY'}});
  fireEvent.change(screen.getByLabelText('Value'), {target: {value: 'line one\nline two'}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await waitFor(() => assert.match(rail().textContent ?? '', /PEM_KEY.*To be added/));
  assert.equal(within(row('PEM_KEY')).getByText(/line one\s*line two/).textContent, 'line one\nline two');
});

test('a removal waits as a removal, says so with a shape and a word, and can be undone', async () => {
  show();
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Remove TOKEN'}));
  assert.match(rail().textContent ?? '', /TOKEN.*To be removed/);
  assert.match(row('TOKEN').textContent ?? '', /Removed/);
  fireEvent.click(screen.getByRole('button', {name: 'Undo the removal of TOKEN'}));
  assert.match(row('TOKEN').textContent ?? '', /Hidden/);
  assert.match(rail().textContent ?? '', /Nothing is waiting/);
  fireEvent.click(screen.getByRole('button', {name: 'Remove API_KEY'}));
  fireEvent.click(within(rail()).getByRole('button', {name: 'Discard all'}));
  assert.match(rail().textContent ?? '', /Nothing is waiting/);
});

test('an edited value hidden again shows from memory without a check, so a lapsed check does not stop it', async () => {
  const server = show({[values]: problem(403, 'Check it is you with your second factor to do this', 'verify_required')});
  await screen.findByText('TOKEN');
  await edit('TOKEN', typed);
  fireEvent.click(screen.getByRole('button', {name: 'Hide all'}));
  assert.match(row('TOKEN').textContent ?? '', /Hidden/);
  fireEvent.click(screen.getByRole('button', {name: 'Reveal the value in TOKEN'}));
  assert.match(row('TOKEN').textContent ?? '', /Edited/);
  assert.equal(screen.queryByRole('dialog'), null);
  assert.ok(!server.paths().includes(values));
});

test('a reveal that hits the check leaves the pending edits untouched, whatever the answer to the check', async () => {
  show({[values]: problem(403, 'Check it is you with your second factor to do this', 'verify_required')});
  await screen.findByText('TOKEN');
  await edit('TOKEN', typed);
  fireEvent.click(screen.getByRole('button', {name: 'Reveal the value in API_KEY'}));
  const check = await screen.findByRole('dialog', {name: 'Check it is you'});
  fireEvent.click(within(check).getByRole('button', {name: 'Cancel'}));
  await settle();
  assert.equal(screen.queryByRole('dialog'), null);
  assert.match(rail().textContent ?? '', /1 edit in staging/);
  assert.match(row('TOKEN').textContent ?? '', /Edited/);
  assert.match(row('API_KEY').textContent ?? '', /Hidden/);
});

test('lock hides every value, an edited one too, and keeps the edit waiting', async () => {
  show({'DELETE /v1/me/verify': {ok: true}});
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Reveal the value in API_KEY'}));
  await within(row('API_KEY')).findByText(stored + '2');
  await edit('TOKEN', typed);
  fireEvent.click(screen.getByRole('button', {name: 'Lock values'}));
  await waitFor(() => assert.ok(!document.body.innerHTML.includes(stored + '2')));
  assert.ok(!document.body.innerHTML.includes(typed), 'the typed value is hidden too');
  assert.match(rail().textContent ?? '', /1 edit in staging/);
});

test('a viewer sees names and hidden values with no edit, remove, add or rail', async () => {
  show({}, 'viewer');
  await screen.findByText('TOKEN');
  assert.equal(screen.queryByRole('button', {name: /^(Edit|Remove|Add variable)/}), null);
  assert.equal(screen.queryByRole('complementary'), null);
});
