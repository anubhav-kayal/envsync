import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {OrgActivity} from '../src/routes/OrgActivity';
import {People} from '../src/routes/People';
import {ReauthProvider} from '../src/routes/Reauth';
import {acme} from '../test-support/directory';
import {problem, withServices} from '../test-support/fake';
import {open as openInvitation, peopleServer} from '../test-support/people';

function show(server: ReturnType<typeof peopleServer>) {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><People address="acme" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
}
const card = () => screen.findByRole('region', {name: 'Invitations'});

test('invitations are listed with a shape and a word for their state, their uses and their end', async () => {
  show(peopleServer());
  const invitations = await card();
  await within(invitations).findByText(/Payments as consumer/);
  const text = invitations.textContent ?? '';
  assert.match(text, /Member · Payments as consumer.*1 of 3 used · until 2026-12-30 10:00 UTC · made by Ola Owner.*Open/);
  assert.match(text, /Member · no workspace.*Used up/);
  assert.equal(within(invitations).getAllByRole('button', {name: /^Revoke/}).length, 1, 'only an open invitation can be revoked');
});

test('making an invitation sends the choices and shows the link once, in a block that says it is not shown again', async () => {
  const link = 'https://envsync.example.test/#/join/join-AAAA-BBBB-CCCC-DDDD';
  const server = peopleServer({'POST /v1/organizations/o1/invitations': () => ({...openInvitation, id: 'i3', code: 'join-AAAA-BBBB-CCCC-DDDD', link})});
  show(server);
  const invitations = await card();
  await within(invitations).findByText(/Payments as consumer/);
  fireEvent.click(within(invitations).getByRole('button', {name: 'Make invitation'}));
  const sheet = screen.getByRole('dialog', {name: 'Make an invitation'});
  fireEvent.change(within(sheet).getByLabelText('People who may use it'), {target: {value: '5'}});
  fireEvent.change(within(sheet).getByLabelText('Valid for'), {target: {value: '24'}});
  fireEvent.change(within(sheet).getByLabelText('Workspace'), {target: {value: 'w1'}});
  fireEvent.change(within(sheet).getByLabelText('Role in the workspace'), {target: {value: 'viewer'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make invitation'}));
  await within(invitations).findByRole('group', {name: 'Invitation link'});
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {role: 'member', maxUses: 5, expiresInHours: 24, workspaceId: 'w1', workspaceRole: 'viewer'});
  assert.equal((within(invitations).getByRole('textbox', {name: 'Invitation link'}) as HTMLInputElement).value, link);
  assert.match(invitations.textContent ?? '', /not shown again/);
  fireEvent.click(within(invitations).getByRole('button', {name: 'I have copied it'}));
  assert.equal(within(invitations).queryByRole('group', {name: 'Invitation link'}), null, 'once dismissed the link is gone');
});

test('only the owner may invite administrators, and a workspace goes only with a member', async () => {
  const admin = peopleServer({}, {...acme, role: 'administrator'});
  show(admin);
  let invitations = await card();
  await within(invitations).findByText(/Payments as consumer/);
  fireEvent.click(within(invitations).getByRole('button', {name: 'Make invitation'}));
  assert.deepEqual(within(screen.getByRole('dialog')).getAllByRole('option').filter(o => ['Member', 'Administrator'].includes(o.textContent ?? '')).map(o => o.textContent), ['Member']);
});

test('an invitation for an administrator carries no workspace', async () => {
  const server = peopleServer({'POST /v1/organizations/o1/invitations': () => ({...openInvitation, link: 'https://envsync.example.test/#/join/join-AAAA-BBBB-CCCC-DDDD'})});
  show(server);
  const invitations = await card();
  await within(invitations).findByText(/Payments as consumer/);
  fireEvent.click(within(invitations).getByRole('button', {name: 'Make invitation'}));
  const sheet = screen.getByRole('dialog');
  fireEvent.change(within(sheet).getByLabelText('Workspace'), {target: {value: 'w1'}});
  fireEvent.change(within(sheet).getByLabelText('Joins as'), {target: {value: 'administrator'}});
  assert.equal(within(sheet).queryByLabelText('Workspace'), null);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make invitation'}));
  await within(invitations).findByRole('group', {name: 'Invitation link'});
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {role: 'administrator', maxUses: 1, expiresInHours: 168});
});

test('revoking an invitation reloads the list, and a failure is said in words', async () => {
  const server = peopleServer({'DELETE /v1/organizations/o1/invitations/i1': {ok: true}});
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: /^Revoke the invitation made/}));
  await screen.findByText('The invitation is revoked.');
  assert.equal(server.seen.filter(item => item.path === '/v1/organizations/o1/invitations' && item.method === 'GET').length, 2);
});

test('a refused revoke says why', async () => {
  show(peopleServer({'DELETE /v1/organizations/o1/invitations/i1': problem(403, 'You do not have permission to do this', 'forbidden')}));
  fireEvent.click(await screen.findByRole('button', {name: /^Revoke the invitation made/}));
  await screen.findByText(/You do not have permission/);
});

test('an ordinary member is shown no invitations and asks for none', async () => {
  const server = peopleServer({}, {...acme, role: 'member'});
  show(server);
  await screen.findByText(/Only administrators see who else/);
  assert.equal(server.seen.some(item => item.path.endsWith('/invitations')), false);
  assert.equal(screen.queryByRole('button', {name: 'Make invitation'}), null);
});

function record(server: ReturnType<typeof peopleServer>, address = 'acme') {
  render(withServices(<OrgActivity address={address} />, {fetch: server.fetch}));
}
const entry = {id: '2', occurredAt: '2026-12-18T09:30:00Z', actor: {kind: 'person', label: 'Ola Owner'}, action: 'member.removed', subject: {kind: 'organization', id: 'o1', label: 'Acme Sample'}, address: '192.0.2.7'};

test('an administrator reads what the organization recorded under its own name', async () => {
  record(peopleServer({'GET /v1/organizations/o1/activity?limit=50': {items: [entry], next: null}}));
  await screen.findByText('member.removed');
  assert.match(document.body.textContent ?? '', /Activity · Acme Sample/);
});

test('a plain member is told the record is for administrators, and an unknown organization is said plainly', async () => {
  const server = peopleServer({}, {...acme, role: 'member'});
  record(server);
  await screen.findByText(/Only administrators see the record of an organization/);
  assert.equal(server.seen.some(item => item.path.includes('/activity')), false);
});

test('an organization that is not there says so', async () => {
  record(peopleServer(), 'nowhere');
  await waitFor(() => assert.ok(screen.getByText(/does not exist, or you are not in it/)));
});
