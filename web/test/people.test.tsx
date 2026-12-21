import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {canManage, People} from '../src/routes/People';
import {ReauthProvider} from '../src/routes/Reauth';
import {acme} from '../test-support/directory';
import {problem, withServices} from '../test-support/fake';
import {peopleServer} from '../test-support/people';

function show(server: ReturnType<typeof peopleServer>, address = 'acme') {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><People address={address} /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
}
const members = () => screen.getByRole('region', {name: 'Members'});
const row = (name: string) => within(members()).getByText(name, {selector: 'b'}).closest('li') as HTMLElement;

test('who may change or remove whom follows the role table', () => {
  assert.equal(canManage('owner', 'administrator'), true);
  assert.equal(canManage('owner', 'owner'), false);
  assert.equal(canManage('administrator', 'member'), true);
  assert.equal(canManage('administrator', 'administrator'), false);
  assert.equal(canManage('member', 'member'), false);
});

test('the owner sees every member with a role tag, and search narrows the list', async () => {
  show(peopleServer());
  await screen.findByText('Bea Admin');
  assert.match(document.body.textContent ?? '', /Acme Sample · 4 people/);
  assert.match(row('Ola Owner').textContent ?? '', /Owner/);
  assert.match(row('Cy Sample').textContent ?? '', /Member/);
  fireEvent.change(screen.getByLabelText('Search people'), {target: {value: 'ADMIN@'}});
  const list = within(members()).getAllByRole('listitem').map(item => item.textContent);
  assert.equal(list.length, 1);
  assert.match(list[0] ?? '', /Bea Admin/);
  fireEvent.change(screen.getByLabelText('Search people'), {target: {value: 'nobody'}});
  assert.ok(screen.getByText('Nobody matches that search.'));
});

test('removing a member opens a sheet naming them, sends nothing until confirmed, then reloads the list', async () => {
  const server = peopleServer({'DELETE /v1/organizations/o1/members/u3': {ok: true}});
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.click(screen.getByRole('button', {name: 'Remove Cy Sample'}));
  assert.equal(server.seen.some(item => item.method === 'DELETE'), false);
  const sheet = screen.getByRole('dialog', {name: 'Remove Cy Sample'});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Cancel'}));
  assert.ok(!screen.queryByRole('dialog'));
  fireEvent.click(screen.getByRole('button', {name: 'Remove Cy Sample'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Remove Cy Sample'}));
  await screen.findByText('Cy Sample is removed.');
  await waitFor(() => assert.equal(server.seen.filter(item => item.path === '/v1/organizations/o1/members').length, 2));
});

const made = {id: 'k9', hint: 'esk1_AbCd', name: 'Deploy', kind: 'service', project: 'billing', permissions: ['reports:write'], state: 'active', expiresAt: null, lastUsedAt: null, createdAt: '2026-12-01T09:00:00Z'};

test('removing a person lists the service keys they made, and revokes them with the removal unless told not to', async () => {
  const server = peopleServer({
    'GET /v1/organizations/o1/members/u3/service-keys': {items: [made, {...made, id: 'k10', name: 'Nightly'}]},
    'DELETE /v1/organizations/o1/members/u3?revokeKeys=true': {ok: true, revokedKeys: 2},
    'DELETE /v1/organizations/o1/members/u3': {ok: true},
  });
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.click(screen.getByRole('button', {name: 'Remove Cy Sample'}));
  const sheet = screen.getByRole('dialog', {name: 'Remove Cy Sample'});
  await within(sheet).findByText('Deploy');
  assert.match(sheet.textContent ?? '', /made 2 service keys that will keep working after they go.*Nightly.*billing/s);
  const box = within(sheet).getByRole('checkbox', {name: 'Revoke these 2 keys as well'}) as HTMLInputElement;
  assert.equal(box.checked, true);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Remove Cy Sample'}));
  await screen.findByText('Cy Sample is removed and 2 keys are revoked.');
  assert.ok(server.paths().includes('DELETE /v1/organizations/o1/members/u3?revokeKeys=true'));
});

test('unticking the offer removes the person and leaves their keys alone', async () => {
  const server = peopleServer({
    'GET /v1/organizations/o1/members/u3/service-keys': {items: [made]},
    'DELETE /v1/organizations/o1/members/u3': {ok: true},
  });
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.click(screen.getByRole('button', {name: 'Remove Cy Sample'}));
  const sheet = screen.getByRole('dialog');
  fireEvent.click(await within(sheet).findByRole('checkbox', {name: 'Revoke this key as well'}));
  fireEvent.click(within(sheet).getByRole('button', {name: 'Remove Cy Sample'}));
  await screen.findByText('Cy Sample is removed.');
  assert.equal(server.paths().some(path => path.includes('revokeKeys')), false);
});

test('a person who made no keys is removed with no offer, and a list that cannot be read does not stop the removal', async () => {
  const server = peopleServer({'DELETE /v1/organizations/o1/members/u4': {ok: true}, 'GET /v1/organizations/o1/members/u4/service-keys': problem(500, 'Request failed')});
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.click(screen.getByRole('button', {name: 'Remove Di Sample'}));
  const sheet = screen.getByRole('dialog');
  assert.equal(within(sheet).queryByRole('checkbox'), null);
  fireEvent.click(within(sheet).getByRole('button', {name: 'Remove Di Sample'}));
  await screen.findByText('Di Sample is removed.');
});

test('an administrator may change only ordinary members, and cannot hand over ownership', async () => {
  show(peopleServer({}, {...acme, role: 'administrator'}));
  await screen.findByText('Bea Admin');
  assert.equal(within(row('Ola Owner')).queryAllByRole('button').length, 0);
  assert.equal(within(row('Bea Admin')).queryAllByRole('button').length, 0);
  assert.deepEqual(within(row('Cy Sample')).getAllByRole('button').map(button => button.textContent), ['Remove']);
});

test('a role change is sent, and a refusal says why in words', async () => {
  const server = peopleServer({'PATCH /v1/organizations/o1/members/u3': problem(403, 'You do not have permission to do this', 'forbidden')});
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.change(within(row('Cy Sample')).getByLabelText('Role of Cy Sample'), {target: {value: 'administrator'}});
  await screen.findByText(/You do not have permission/);
  assert.deepEqual(server.seen.find(item => item.method === 'PATCH')?.body, {role: 'administrator'});
  assert.match(screen.getByRole('alert').textContent ?? '', /Problem\./);
});

test('handing over ownership needs a recent sign-in, asks for the password, then repeats', async () => {
  let recent = false;
  const server = peopleServer({
    'POST /v1/organizations/o1/transfer': () => recent ? {id: 'o1'} : problem(403, 'Sign in again', 'recent_signin'),
    'POST /v1/me/reauth': () => { recent = true; return {ok: true}; },
  });
  show(server);
  await screen.findByText('Bea Admin');
  fireEvent.click(screen.getByRole('button', {name: 'Hand ownership to Cy Sample'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Hand over ownership'}));
  const confirm = await screen.findByRole('dialog', {name: 'Confirm it is you'});
  fireEvent.change(within(confirm).getByLabelText('Your current password'), {target: {value: 'a synthetic passphrase 1'}});
  fireEvent.click(within(confirm).getByRole('button', {name: 'Confirm and continue'}));
  await waitFor(() => assert.equal(server.seen.filter(item => item.path.endsWith('/transfer')).length, 2));
  assert.deepEqual(server.seen.filter(item => item.path.endsWith('/transfer')).map(item => item.body), [{userId: 'u3'}, {userId: 'u3'}]);
});

test('an ordinary member sees no list, only how to leave, and leaving goes to the directory; the owner cannot leave', async () => {
  const server = peopleServer({'POST /v1/organizations/o1/leave': {ok: true}}, {...acme, role: 'member'});
  show(server);
  await screen.findByText(/Only administrators see who else/);
  assert.equal(server.seen.some(item => item.path.endsWith('/members') || item.path.endsWith('/invitations')), false);
  fireEvent.click(screen.getByRole('button', {name: 'Leave this organization'}));
  fireEvent.click(within(screen.getByRole('dialog', {name: 'Leave Acme Sample'})).getByRole('button', {name: 'Leave Acme Sample'}));
  await waitFor(() => assert.equal(window.location.hash, '#/'));
});

test('the owner is told to hand the organization over before leaving', async () => {
  show(peopleServer());
  await screen.findByText(/Hand it to someone else before you leave/);
  assert.equal(screen.queryByRole('button', {name: 'Leave this organization'}), null);
});

test('an organization that is not yours looks the same as one that does not exist', async () => {
  show(peopleServer(), 'nowhere');
  await screen.findByText(/does not exist, or you are not in it/);
});

test('each workspace lists its people with their role, and ordinary members not in it can be added', async () => {
  show(peopleServer());
  const payments = await screen.findByRole('region', {name: 'Payments'});
  await within(payments).findByText('Cy Sample');
  assert.ok(within(payments).getByLabelText('Role of Cy Sample in Payments'));
  const platform = screen.getByRole('region', {name: 'Platform'});
  await within(platform).findByText('No ordinary member is listed here yet.');
  fireEvent.click(within(payments).getByRole('button', {name: 'Add to Payments'}));
  const options = within(screen.getByRole('dialog')).getAllByRole('option').map(option => option.textContent);
  assert.deepEqual(options.slice(0, 1), ['Di Sample'], 'Cy is listed already; the owner and the administrator are never offered');
});

test('adding someone sends their role for that workspace and draws it again', async () => {
  let listed: unknown[] = [];
  const server = peopleServer({
    'GET /v1/workspaces/w2/members': () => ({items: listed}),
    'PUT /v1/workspaces/w2/members/u3': () => { listed = [{userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'maintainer'}]; return {ok: true}; },
    'PUT /v1/workspaces/w2/members/u4': () => { listed = [{userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'maintainer'}]; return {ok: true}; },
  });
  show(server);
  const platform = await screen.findByRole('region', {name: 'Platform'});
  await within(platform).findByText('No ordinary member is listed here yet.');
  fireEvent.click(within(platform).getByRole('button', {name: 'Add to Platform'}));
  const sheet = screen.getByRole('dialog');
  fireEvent.change(within(sheet).getByLabelText('Person'), {target: {value: 'u4'}});
  fireEvent.change(within(sheet).getByLabelText('Role'), {target: {value: 'maintainer'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Add to Platform'}));
  await within(platform).findByText('Di Sample');
  const put = server.seen.find(item => item.method === 'PUT');
  assert.deepEqual([put?.path, put?.body], ['/v1/workspaces/w2/members/u4', {role: 'maintainer'}]);
});

test('a workspace role is changed and a person taken out, and a refusal is said in place', async () => {
  const server = peopleServer({'PUT /v1/workspaces/w1/members/u3': {ok: true}, 'DELETE /v1/workspaces/w1/members/u3': problem(403, 'You do not have permission to do this', 'forbidden')});
  show(server);
  const payments = await screen.findByRole('region', {name: 'Payments'});
  await within(payments).findByText('Cy Sample');
  fireEvent.change(within(payments).getByLabelText('Role of Cy Sample in Payments'), {target: {value: 'maintainer'}});
  await waitFor(() => assert.deepEqual(server.seen.find(item => item.method === 'PUT')?.body, {role: 'maintainer'}));
  fireEvent.click(within(payments).getByRole('button', {name: 'Take Cy Sample out of Payments'}));
  await within(payments).findByText(/You do not have permission/);
  assert.ok(screen.getByRole('region', {name: 'Platform'}), 'the rest of the page stays');
});

test('administrators see who has a second factor in words, and when it is required a count of who still has none', async () => {
  const everyoneWithFactors = [
    {userId: 'u1', name: 'Ola Owner', email: 'owner@example.test', role: 'owner', hasFactor: true},
    {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member', hasFactor: false},
    {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'member', hasFactor: false},
  ];
  show(peopleServer({'GET /v1/organizations/o1/members': {items: everyoneWithFactors}}, {...acme, requireSecondFactor: true}));
  await screen.findByText('Cy Sample');
  assert.match(row('Ola Owner').textContent ?? '', /Second factor on/);
  assert.match(row('Cy Sample').textContent ?? '', /No second factor/);
  assert.ok(row('Cy Sample').querySelector('.st.miss'), 'missing is a shape too');
  assert.match(document.body.textContent ?? '', /2 people have no second factor yet\. Their personal access keys do not work here/);
});

test('when the rule is off a missing factor is shown quietly and nothing is counted', async () => {
  show(peopleServer({'GET /v1/organizations/o1/members': {items: [{userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member', hasFactor: false}]}}));
  await screen.findByText('Cy Sample');
  assert.ok(row('Cy Sample').querySelector('.st.unk'));
  assert.equal(/have no second factor yet/.test(document.body.textContent ?? ''), false);
});

test('the owner resets a member who has a factor: a sheet says what is lost and what is recorded, and only then is anything sent', async () => {
  const withFactor = [{userId: 'u1', name: 'Ola Owner', email: 'owner@example.test', role: 'owner', hasFactor: true},
    {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member', hasFactor: true}, {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'member', hasFactor: false}];
  const server = peopleServer({'GET /v1/organizations/o1/members': {items: withFactor}, 'POST /v1/organizations/o1/members/u3/reset-factors': {ok: true}});
  show(server);
  await screen.findByText('Cy Sample');
  assert.equal(within(row('Di Sample')).queryByRole('button', {name: /Reset second factors/}), null, 'nothing to reset');
  assert.equal(within(row('Ola Owner')).queryByRole('button', {name: /Reset second factors/}), null, 'not the owner');
  fireEvent.click(within(row('Cy Sample')).getByRole('button', {name: 'Reset second factors of Cy Sample'}));
  const sheet = await screen.findByRole('dialog', {name: 'Reset second factors of Cy Sample'});
  assert.match(sheet.textContent ?? '', /signed out everywhere.*no other organization.*operator/);
  assert.equal(server.paths().some(path => path.includes('reset-factors')), false);
  fireEvent.click(screen.getByRole('button', {name: 'Reset second factors'}));
  await waitFor(() => assert.ok(server.paths().includes('POST /v1/organizations/o1/members/u3/reset-factors')));
  await waitFor(() => assert.match(document.querySelector('.toasts')?.textContent ?? '', /Cy Sample can now sign in with their password alone/));
});

test('a reset for a person who belongs elsewhere says so in the sheet, and an administrator is not offered it', async () => {
  const withFactor = [{userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member', hasFactor: true}];
  show(peopleServer({'GET /v1/organizations/o1/members': {items: withFactor}, 'POST /v1/organizations/o1/members/u3/reset-factors': problem(409, 'This person belongs to other organizations too, so only an operator can reset their second factors', 'elsewhere')}));
  await screen.findByText('Cy Sample');
  fireEvent.click(within(row('Cy Sample')).getByRole('button', {name: 'Reset second factors of Cy Sample'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Reset second factors'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /only an operator can reset/);
  cleanup();
  show(peopleServer({'GET /v1/organizations/o1/members': {items: withFactor}}, {...acme, role: 'administrator'}));
  await screen.findByText('Cy Sample');
  assert.equal(screen.queryByRole('button', {name: /Reset second factors of/}), null);
});
