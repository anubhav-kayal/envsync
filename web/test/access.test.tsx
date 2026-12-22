import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Access, reach} from '../src/routes/Access';
import {ReauthProvider} from '../src/routes/Reauth';
import type {ProjectRecord} from '../src/types';
import {fakeServer, problem, withServices} from '../test-support/fake';

const org = [
  {userId: 'u1', name: 'Ola Owner', email: 'owner@example.test', role: 'owner'},
  {userId: 'u2', name: 'Bea Admin', email: 'admin@example.test', role: 'administrator'},
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member'},
];
const space = [
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'maintainer'},
  {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'viewer'},
  {userId: 'u5', name: 'Ed Sample', email: 'ed@example.test', role: 'consumer'},
];
const project: ProjectRecord = {id: 'billing', name: 'Billing', description: '', organizationId: 'o1', workspaceId: 'w1', restricted: false, role: 'owner'};
const server = (extra: Record<string, unknown> = {}, listed: unknown[] = []) => fakeServer({
  'GET /v1/organizations/o1/members': {items: org},
  'GET /v1/workspaces/w1/members': {items: space},
  'GET /v1/organizations/o1/workspaces': {items: [{id: 'w1', name: 'Payments'}, {id: 'w2', name: 'Platform'}]},
  'GET /v1/projects/billing/people': {items: listed},
  'GET /v1/projects/billing/keys': {items: []},
  ...extra,
});
function show(fake: ReturnType<typeof server>, found: ProjectRecord = project, changed: () => void = () => {}) {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Access project={found} onChanged={changed} /></ReauthProvider></ToastProvider>, {fetch: fake.fetch}));
}

test('an unrestricted project is reached by administrators and the whole workspace, and a viewer cannot read values', () => {
  const {reaching, waiting} = reach({restricted: false}, org, space, new Set());
  assert.deepEqual(reaching.map(item => [item.userId, item.values]), [['u1', true], ['u2', true], ['u3', true], ['u4', false], ['u5', true]]);
  assert.deepEqual(waiting, []);
});

test('a restricted project is reached only by administrators and the people listed for it', () => {
  const {reaching, waiting} = reach({restricted: true}, org, space, new Set(['u5']));
  assert.deepEqual(reaching.map(item => item.userId), ['u1', 'u2', 'u5']);
  assert.deepEqual(waiting.map(item => item.userId), ['u3', 'u4']);
  assert.match(waiting[0]?.why ?? '', /not listed/);
});

test('the access view says who reaches the project, why, and what they can read, with a word for each', async () => {
  show(server());
  await screen.findByText('Di Sample');
  const text = document.body.textContent ?? '';
  assert.match(text, /Access to Billing/);
  assert.match(text, /Open to the workspace/);
  const ola = screen.getByText('Ola Owner').closest('li')!;
  assert.match(ola.textContent ?? '', /Owner of the organization, who reaches every project.*Names and readiness.*Stored values/);
  const di = screen.getByText('Di Sample').closest('li')!;
  assert.match(di.textContent ?? '', /Viewer in the workspace.*Names and readiness.*No stored values/);
});

test('restricting, listing and taking off send the right requests and tell the page to read itself again', async () => {
  const fake = server({
    'PUT /v1/projects/billing/restriction': {id: 'billing', restricted: false},
    'PUT /v1/projects/billing/people/u4': {ok: true},
    'DELETE /v1/projects/billing/people/u5': {ok: true},
  }, [{userId: 'u5'}]);
  let changed = 0;
  show(fake, {...project, restricted: true}, () => changed++);
  await screen.findByText('In the workspace, not listed');
  assert.match(document.body.textContent ?? '', /Restricted/);
  fireEvent.click(screen.getByRole('button', {name: 'Lift the restriction'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Lift the restriction'}));
  await waitFor(() => assert.deepEqual(fake.seen.find(item => item.path.endsWith('/restriction'))?.body, {restricted: false}));
  fireEvent.click(await screen.findByRole('button', {name: 'List Di Sample for this project'}));
  await waitFor(() => assert.ok(fake.seen.some(item => item.method === 'PUT' && item.path === '/v1/projects/billing/people/u4')));
  fireEvent.click(await screen.findByRole('button', {name: 'Take off Ed Sample from this project'}));
  await waitFor(() => assert.ok(fake.seen.some(item => item.method === 'DELETE' && item.path === '/v1/projects/billing/people/u5')));
  assert.ok(changed >= 3);
});

test('someone who is not an administrator sees only their own role, and asks for no list', async () => {
  const fake = server();
  show(fake, {...project, role: 'consumer'});
  await screen.findByText(/Your role here is/);
  assert.match(document.body.textContent ?? '', /Consumer/);
  assert.equal(fake.seen.some(item => item.path.endsWith('/members') || item.path.endsWith('/people')), false);
});

test('a project is moved to another workspace of the organization, and the one it is in is not offered', async () => {
  const fake = server({'POST /v1/projects/billing/move': {ok: true}});
  show(fake);
  await screen.findByText('Di Sample');
  await waitFor(() => assert.ok(screen.getByRole('button', {name: 'Move project'})));
  fireEvent.click(screen.getByRole('button', {name: 'Move project'}));
  const sheet = screen.getByRole('dialog', {name: 'Move Billing'});
  assert.deepEqual(within(sheet).getAllByRole('option').map(option => option.textContent), ['Platform']);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Move project'}));
  await waitFor(() => assert.deepEqual(fake.seen.find(item => item.path.endsWith('/move'))?.body, {workspaceId: 'w2'}));
});

test('a project is deleted only after its name is typed exactly, and then the directory opens', async () => {
  const fake = server({'DELETE /v1/projects/billing': {ok: true}});
  show(fake);
  await screen.findByText('Di Sample');
  window.location.hash = '#/project/billing/access';
  fireEvent.click(screen.getByRole('button', {name: 'Delete project'}));
  const sheet = screen.getByRole('dialog', {name: 'Delete Billing'});
  fireEvent.change(within(sheet).getByLabelText('Type Billing to confirm'), {target: {value: 'billing'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Delete Billing'}));
  await within(sheet).findByText(/Type the name exactly as shown/);
  assert.equal(fake.seen.some(item => item.method === 'DELETE'), false, 'a different spelling deletes nothing');
  fireEvent.change(within(sheet).getByLabelText('Type Billing to confirm'), {target: {value: ' Billing '}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Delete Billing'}));
  await waitFor(() => assert.ok(fake.seen.some(item => item.method === 'DELETE' && item.path === '/v1/projects/billing')));
  await waitFor(() => assert.equal(window.location.hash, '#/'));
});

test('a refused change is said in words, and a change that needs a recent sign-in asks for the password and repeats', async () => {
  let recent = false;
  const fake = server({
    'PUT /v1/projects/billing/restriction': () => recent ? {id: 'billing'} : problem(403, 'Sign in again', 'recent_signin'),
    'POST /v1/me/reauth': () => { recent = true; return {ok: true}; },
  });
  show(fake);
  await screen.findByText('Di Sample');
  fireEvent.click(screen.getByRole('button', {name: 'Restrict to listed people'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Restrict to listed people'}));
  const confirm = await screen.findByRole('dialog', {name: 'Confirm it is you'});
  fireEvent.change(within(confirm).getByLabelText('Your current password'), {target: {value: 'a synthetic passphrase 1'}});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Confirm and continue'}));
  await waitFor(() => assert.equal(fake.seen.filter(item => item.path.endsWith('/restriction')).length, 2));
});

test('a failing list of people is said in words', async () => {
  show(server({'GET /v1/projects/billing/people': problem(403, 'You do not have permission to do this', 'forbidden')}));
  await screen.findByText(/You do not have permission/);
});

test('service keys sit under the project\'s access for maintainers and above, and a viewer or consumer is shown none and asks for none', async () => {
  const fake = server();
  show(fake, {...project, role: 'maintainer'});
  assert.ok(await screen.findByRole('region', {name: 'Service keys'}));
  assert.match(document.body.textContent ?? '', /Only administrators see who else has access/);
  assert.ok(fake.paths().includes('GET /v1/projects/billing/keys'));
  cleanup();
  for (const role of ['viewer', 'consumer']) {
    const quiet = server();
    show(quiet, {...project, role});
    await screen.findByText(/Only administrators see who else has access/);
    assert.equal(screen.queryByRole('region', {name: 'Service keys'}), null, role);
    assert.equal(quiet.seen.some(item => item.path.endsWith('/keys')), false, role);
    cleanup();
  }
  show(server(), project);
  assert.ok(await screen.findByRole('region', {name: 'Service keys'}), 'an owner sees them beside the people');
});

test('file credentials are accepted until an administrator turns them off, and the steps say what to do first', async () => {
  const fake = server({'PUT /v1/projects/billing/file-credentials': {id: 'billing', fileCredentials: false}});
  let changed = 0;
  show(fake, {...project, fileCredentials: true}, () => { changed++; });
  const card = await screen.findByRole('region', {name: 'Credentials from the projects file'});
  assert.match(card.textContent ?? '', /Accepted.*Make a service key above.*ENVSYNC_PUBLISH_TOKEN.*Remove this project's tokens.*older EnvSync image ignores/s);
  fireEvent.click(within(card).getByRole('button', {name: 'Stop accepting file credentials'}));
  const sheet = screen.getByRole('dialog', {name: 'Stop accepting file credentials for Billing'});
  assert.match(sheet.textContent ?? '', /fail at once/);
  assert.equal(fake.seen.some(item => item.method === 'PUT'), false, 'nothing is sent before it is confirmed');
  fireEvent.click(within(sheet).getByRole('button', {name: 'Stop accepting them'}));
  await screen.findByText(/no longer open Billing/);
  assert.deepEqual(fake.seen.find(item => item.method === 'PUT')?.body, {accept: false});
  assert.equal(changed, 1, 'the project is read again');
});

test('refused file credentials can be turned back on in one step, and an older server that does not say counts as accepted', async () => {
  const fake = server({'PUT /v1/projects/billing/file-credentials': {id: 'billing', fileCredentials: true}});
  show(fake, {...project, fileCredentials: false});
  const card = await screen.findByRole('region', {name: 'Credentials from the projects file'});
  assert.match(card.textContent ?? '', /Refused.*as if they were wrong/);
  assert.equal(within(card).queryByRole('list'), null, 'no steps once they are off');
  fireEvent.click(within(card).getByRole('button', {name: 'Accept file credentials again'}));
  await screen.findByText(/accepted again for Billing/);
  assert.deepEqual(fake.seen.find(item => item.method === 'PUT')?.body, {accept: true});
  cleanup();
  show(server(), project);
  assert.match((await screen.findByRole('region', {name: 'Credentials from the projects file'})).textContent ?? '', /Accepted/);
});

test('a refused change says why, and only an administrator sees the card', async () => {
  show(server({'PUT /v1/projects/billing/file-credentials': problem(403, 'You do not have permission to do this', 'forbidden')}), project);
  fireEvent.click(await screen.findByRole('button', {name: 'Stop accepting file credentials'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Stop accepting them'}));
  await screen.findByText(/You do not have permission/);
  cleanup();
  show(server(), {...project, role: 'maintainer'});
  await screen.findByRole('region', {name: 'Service keys'});
  assert.equal(screen.queryByRole('region', {name: 'Credentials from the projects file'}), null);
});
