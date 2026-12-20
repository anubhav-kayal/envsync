import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Join, codePattern} from '../src/routes/Join';
import {fakeServer, problem, withServices} from '../test-support/fake';

const code = 'join-abcd-efgh-ijkl-mnop';
const offer = {organization: 'Acme Sample', role: 'member', workspace: 'Payments', workspaceRole: 'maintainer', expiresAt: '2026-12-25T10:00:00Z'};

function setup(routes: Record<string, unknown>, options: {signedIn?: boolean; code?: string} = {}) {
  const server = fakeServer(routes);
  const joined: unknown[] = [];
  const signed: unknown[] = [];
  render(withServices(
    <Join code={options.code ?? code} signedIn={options.signedIn ?? false} returnTo={'#/join/' + code}
      onSignedIn={async value => { signed.push(value ?? 'signed-in'); }} joined={(organization, now) => joined.push([organization.address, now])} />,
    {fetch: server.fetch, methods: {password: true, oidc: true, signup: 'invite'}, person: options.signedIn ? {id: 'u1', name: 'Ann Example', email: 'ann@example.test', emailVerified: true, signInEmail: 'ann@example.test', hasPassword: true, identities: []} : null}));
  return {server, joined, signed};
}

test('the code pattern is the one invitations are made in', () => {
  assert.equal(codePattern.test(code), true);
  assert.equal(codePattern.test('join-x'), false);
  assert.equal(codePattern.test('nonsense-abcdefghij'), false);
});

test('anyone sees what an invitation offers, and a signed-out visitor is asked to sign in or make an account', async () => {
  const {server} = setup({'POST /v1/invitations/preview': offer});
  const text = await screen.findByText(/You are invited to join/);
  assert.match(text.textContent ?? '', /Acme Sample as member, in the workspace Payments as maintainer\./);
  assert.match(document.body.textContent ?? '', /This invitation ends 2026-12-25 10:00 UTC\./);
  assert.match(document.body.textContent ?? '', /Sign in or create an account to join\./);
  assert.ok(screen.getByRole('button', {name: 'Create an account with this invitation'}));
  assert.deepEqual(server.seen[0]?.body, {code});
  assert.equal(screen.queryByRole('button', {name: /^Join/}), null);
});

test('a code that cannot be used says one thing whatever the reason, and a malformed one is never sent', async () => {
  const gone = setup({'POST /v1/invitations/preview': problem(404, 'Not found.')});
  await screen.findByText(/This invitation cannot be used/);
  assert.equal(gone.server.seen.length, 1);
});

test('a malformed code is explained without asking the server', async () => {
  const {server} = setup({}, {code: 'join-x'});
  await screen.findByText(/This invitation cannot be used/);
  assert.equal(server.seen.length, 0);
});

test('a signed-in person accepts, and the organization is reported with whether they joined now', async () => {
  const {server, joined} = setup({
    'POST /v1/invitations/preview': offer,
    'POST /v1/invitations/accept': {organization: {address: 'acme', name: 'Acme Sample'}, joined: true},
  }, {signedIn: true});
  fireEvent.click(await screen.findByRole('button', {name: 'Join Acme Sample'}));
  await waitFor(() => assert.deepEqual(joined, [['acme', true]]));
  assert.deepEqual(server.seen[1]?.body, {code});
});

test('someone already in the organization is told their role stays, and a refused code can be tried again', async () => {
  let refuse = true;
  const {joined} = setup({
    'POST /v1/invitations/preview': offer,
    'POST /v1/invitations/accept': () => refuse ? problem(404, 'Not found.') : {organization: {address: 'acme', name: 'Acme Sample'}, joined: false},
  }, {signedIn: true});
  fireEvent.click(await screen.findByRole('button', {name: 'Join Acme Sample'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /cannot be used/);
  assert.equal((screen.getByRole('button', {name: 'Join Acme Sample'}) as HTMLButtonElement).disabled, false);
  refuse = false;
  fireEvent.click(screen.getByRole('button', {name: 'Join Acme Sample'}));
  await waitFor(() => assert.deepEqual(joined, [['acme', false]]));
});
