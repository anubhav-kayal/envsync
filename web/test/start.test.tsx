import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {codeIn, Start} from '../src/routes/Start';
import {fakeServer, problem, withServices} from '../test-support/fake';

function setup(routes: Record<string, unknown>) {
  const server = fakeServer(routes);
  render(withServices(<ToastProvider><Start /></ToastProvider>, {fetch: server.fetch, person: null}));
  return server;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});

test('a person with no organization is offered to start one or join one, and starting one opens it with a notice', async () => {
  const server = setup({'POST /v1/organizations': {address: 'acme', name: 'Acme Sample'}});
  assert.ok(screen.getByRole('heading', {level: 1, name: 'Start or join'}));
  assert.ok(screen.getByRole('heading', {name: 'Start an organization'}));
  assert.ok(screen.getByRole('heading', {name: 'Join with an invitation'}));
  type('Organization name', ' Acme Sample ');
  fireEvent.click(screen.getByRole('button', {name: 'Create organization'}));
  await waitFor(() => assert.equal(window.location.hash, '#/org/acme'));
  assert.deepEqual(server.seen[0]?.body, {name: 'Acme Sample'});
  assert.match((await screen.findAllByRole('status')).map(node => node.textContent).join(' '), /Organization Acme Sample created\./);
});

test('a pasted invitation link is reduced to its code, and the field is cleared after use', async () => {
  assert.equal(codeIn('https://envsync.example.test/#/join/join-abcd-efgh-ijkl-mnop'), 'join-abcd-efgh-ijkl-mnop');
  assert.equal(codeIn('  join-abcd-efgh-ijkl-mnop '), 'join-abcd-efgh-ijkl-mnop');
  assert.equal(codeIn('  something else '), 'something else');
  const server = setup({'POST /v1/invitations/accept': {organization: {address: 'acme', name: 'Acme Sample'}, joined: true}});
  type('Invitation code or link', 'see https://x.example.test/#/join/join-abcd-efgh-ijkl-mnop');
  fireEvent.click(screen.getByRole('button', {name: 'Join'}));
  await waitFor(() => assert.equal(window.location.hash, '#/org/acme'));
  assert.deepEqual(server.seen[0]?.body, {code: 'join-abcd-efgh-ijkl-mnop'});
  assert.equal((screen.getByLabelText('Invitation code or link') as HTMLInputElement).value, '');
});

test('a bad invitation gets one plain sentence whatever the reason', async () => {
  setup({'POST /v1/invitations/accept': problem(404, 'Not found.')});
  type('Invitation code or link', 'join-zzzz-zzzz');
  fireEvent.click(screen.getByRole('button', {name: 'Join'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /That invitation cannot be used\. Check the code, or ask for a new one\./);
});

test('a failure to start an organization says what the server said', async () => {
  setup({'POST /v1/organizations': problem(409, 'That address is taken.')});
  type('Organization name', 'Acme');
  fireEvent.click(screen.getByRole('button', {name: 'Create organization'}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /That address is taken\./);
});
