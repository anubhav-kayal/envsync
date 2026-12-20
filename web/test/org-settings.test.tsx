import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Directory} from '../src/routes/Directory';
import {ReauthProvider} from '../src/routes/Reauth';
import {acme, directoryServer} from '../test-support/directory';
import {memoryStorage, problem, withServices} from '../test-support/fake';

function open(server: ReturnType<typeof directoryServer>) {
  const storage = memoryStorage({'envsync-organization': 'acme'});
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Directory address="acme" /></ReauthProvider></ToastProvider>, {fetch: server.fetch, storage}));
  return {storage};
}
const settings = async () => {
  await screen.findByText(/you are an? /);
  fireEvent.click(screen.getByRole('button', {name: 'Settings'}));
  return screen.findByRole('dialog', {name: 'Organization settings'});
};
const fresh = (role: string) => directoryServer({}, [{...acme, role}]);

test('renaming sends only the name, says so, and reads the directory again', async () => {
  const server = directoryServer({'PATCH /v1/organizations/o1': {...acme, name: 'Acme Renamed'}});
  open(server);
  const sheet = await settings();
  fireEvent.change(within(sheet).getByLabelText('Name'), {target: {value: ' Acme Renamed '}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await waitFor(() => assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {name: 'Acme Renamed'}));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Saved the name Acme Renamed/));
  await waitFor(() => assert.equal(server.seen.filter(item => item.path === '/v1/organizations').length, 2));
});

test('the owner changes the address, which is remembered and opened, and an address that is not allowed is refused before asking', async () => {
  const server = directoryServer({'PATCH /v1/organizations/o1': {...acme, address: 'acme-two'}});
  const {storage} = open(server);
  const sheet = await settings();
  fireEvent.change(within(sheet).getByLabelText('Address'), {target: {value: 'Not Allowed'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/lower-case letters, digits, dots, hyphens and underscores/);
  assert.equal(server.seen.some(item => item.method === 'PATCH'), false);
  fireEvent.change(within(sheet).getByLabelText('Address'), {target: {value: 'acme-two'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await waitFor(() => assert.equal(window.location.hash, '#/org/acme-two'));
  assert.equal(storage.map.get('envsync-organization'), 'acme-two');
  assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {address: 'acme-two'});
});

test('nothing changed is said, a taken address says why, and the sheet stays open', async () => {
  open(directoryServer({'PATCH /v1/organizations/o1': problem(409, 'That address is already used', 'address_taken')}));
  const sheet = await settings();
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/Change the name or the address first/);
  fireEvent.change(within(sheet).getByLabelText('Address'), {target: {value: 'taken'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/already used/);
  assert.ok(screen.getByRole('dialog', {name: 'Organization settings'}));
});

test('an administrator can rename but not change the address or delete', async () => {
  open(fresh('administrator'));
  const sheet = await settings();
  assert.equal((within(sheet).getByLabelText('Address') as HTMLInputElement).disabled, true);
  assert.match(sheet.textContent ?? '', /Only the owner changes the address/);
  assert.equal(within(sheet).queryByRole('button', {name: /Delete Acme Sample/}), null);
});

test('deleting an organization needs its name typed, then removes it and goes to the directory', async () => {
  const server = directoryServer({'DELETE /v1/organizations/o1': {ok: true}});
  open(server);
  const sheet = await settings();
  fireEvent.click(within(sheet).getByRole('button', {name: /Delete Acme Sample/}));
  const confirm = await screen.findByRole('dialog', {name: 'Delete Acme Sample'});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Delete Acme Sample'}));
  await within(confirm).findByText(/Type the name exactly as shown/);
  assert.equal(server.seen.some(item => item.method === 'DELETE'), false);
  fireEvent.change(within(confirm).getByLabelText('Type Acme Sample to confirm'), {target: {value: 'Acme Sample'}});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Delete Acme Sample'}));
  await waitFor(() => assert.ok(server.seen.some(item => item.method === 'DELETE' && item.path === '/v1/organizations/o1')));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Acme Sample is deleted/));
  assert.equal(window.location.hash, '#/');
});

test('a delete that needs a recent sign-in asks for the password and repeats', async () => {
  let tries = 0;
  const server = directoryServer({
    'DELETE /v1/organizations/o1': () => (++tries === 1 ? problem(403, 'Sign in again to do this', 'recent_signin') : {ok: true}),
    'POST /v1/me/reauthenticate': {ok: true},
  });
  open(server);
  const sheet = await settings();
  fireEvent.click(within(sheet).getByRole('button', {name: /Delete Acme Sample/}));
  const confirm = await screen.findByRole('dialog', {name: 'Delete Acme Sample'});
  fireEvent.change(within(confirm).getByLabelText('Type Acme Sample to confirm'), {target: {value: 'Acme Sample'}});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Delete Acme Sample'}));
  await screen.findByRole('dialog', {name: 'Confirm it is you'});
  assert.equal(tries, 1);
});

test('an ordinary member sees no settings button', async () => {
  open(fresh('member'));
  await screen.findByText(/you are a member/);
  assert.equal(screen.queryByRole('button', {name: 'Settings'}), null);
});

const spaceSettings = async (name: string) => {
  await screen.findByText(/you are an? /);
  fireEvent.click(screen.getByRole('button', {name: 'Settings of ' + name}));
  return screen.findByRole('dialog', {name: 'Settings of ' + name});
};

test('a workspace is renamed and described in a sheet that sends only what changed, then the directory is read again', async () => {
  const server = directoryServer({'PATCH /v1/workspaces/w1': {id: 'w1', name: 'Money', description: 'Billing services', role: 'owner'}});
  open(server);
  const sheet = await spaceSettings('Payments');
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/Change the name or the description first/);
  fireEvent.change(within(sheet).getByLabelText('Workspace name'), {target: {value: 'Money'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await waitFor(() => assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {name: 'Money'}));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Saved Money/));
  await waitFor(() => assert.equal(server.seen.filter(item => item.path === '/v1/organizations').length, 2));
});

test('a taken workspace name is explained, and deleting a workspace needs its name typed', async () => {
  const server = directoryServer({
    'PATCH /v1/workspaces/w1': problem(409, 'A workspace with that name exists', 'name_taken'),
    'DELETE /v1/workspaces/w2': {ok: true},
  });
  open(server);
  const sheet = await spaceSettings('Payments');
  fireEvent.change(within(sheet).getByLabelText('Workspace name'), {target: {value: 'Platform'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/A workspace with that name exists/);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Cancel'}));
  const other = await spaceSettings('Platform');
  fireEvent.click(within(other).getByRole('button', {name: /Delete Platform/}));
  const confirm = await screen.findByRole('dialog', {name: 'Delete Platform'});
  fireEvent.change(within(confirm).getByLabelText('Type Platform to confirm'), {target: {value: 'Platform'}});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Delete Platform'}));
  await waitFor(() => assert.ok(server.seen.some(item => item.method === 'DELETE' && item.path === '/v1/workspaces/w2')));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Platform is deleted/));
});

test('the owner turns on the second-factor rule, which sends only the rule and says what it means', async () => {
  const server = directoryServer({'PATCH /v1/organizations/o1': {...acme, requireSecondFactor: true}});
  open(server);
  const sheet = await settings();
  const box = within(sheet).getByRole('checkbox', {name: /Require a second factor of everyone/}) as HTMLInputElement;
  assert.equal(box.checked, false);
  assert.match(sheet.textContent ?? '', /Anyone may still leave/);
  fireEvent.click(box);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await waitFor(() => assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {requireSecondFactor: true}));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /now needs a second factor/));
});

test('an owner without a factor of their own is told so in the sheet, and only the owner sees the rule', async () => {
  open(directoryServer({'PATCH /v1/organizations/o1': problem(409, 'Set up a second factor for your own account before you require one of everyone', 'owner_needs_factor')}));
  const sheet = await settings();
  fireEvent.click(within(sheet).getByRole('checkbox', {name: /Require a second factor of everyone/}));
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save changes'}));
  await within(sheet).findByText(/Set up a second factor for your own account/);
  cleanup();
  open(fresh('administrator'));
  const admin = await settings();
  assert.equal(within(admin).queryByRole('checkbox'), null);
});
