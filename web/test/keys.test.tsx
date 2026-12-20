import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Keys} from '../src/routes/Keys';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {keysServer, old, secret} from '../test-support/keys';

function show(server: ReturnType<typeof keysServer>, project?: string) {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Keys project={project} title={project ? 'Service keys' : 'Personal access keys'} purpose="What keys are for." /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
}
const card = (name = 'Personal access keys') => screen.findByRole('region', {name});

test('keys are listed with a hint, what each may do, when it expires and was last used, and a shape with a word for its state', async () => {
  show(keysServer());
  const keys = await card();
  await within(keys).findByText('Pipeline');
  const text = keys.textContent ?? '';
  assert.match(text, /Pipeline.*esk1_AbCd….*Publish reports.*Expires 2027-03-01 23:59 UTC · last used 2026-12-20 10:00 UTC.*Active/);
  assert.match(text, /Old laptop.*esk1_WxYz….*Read reports and policy, Edit policy.*No expiry · never used.*Revoked/);
  assert.equal(text.includes('Q'.repeat(10)), false);
});

test('making a key sends the name, the permissions and the expiry, and shows the key once, in a block that says so', async () => {
  const server = keysServer({'POST /v1/me/keys': () => ({...old, id: 'k3', name: 'CI', state: 'active', key: secret})});
  show(server);
  const keys = await card();
  await within(keys).findByText('Pipeline');
  fireEvent.click(within(keys).getByRole('button', {name: 'Make a key'}));
  const sheet = screen.getByRole('dialog', {name: 'Make a personal key'});
  fireEvent.change(within(sheet).getByLabelText('Name'), {target: {value: '  CI  '}});
  fireEvent.click(within(sheet).getByRole('checkbox', {name: /Publish reports/}));
  fireEvent.change(within(sheet).getByLabelText('Expires on'), {target: {value: '2027-01-15'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make key'}));
  const block = await within(keys).findByRole('group', {name: 'Access key'});
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {name: 'CI', permissions: ['reports:read', 'reports:write'], expiresAt: '2027-01-15'});
  assert.equal((within(block).getByRole('textbox', {name: 'Access key'}) as HTMLInputElement).value, secret);
  assert.match(block.textContent ?? '', /not shown again/);
  fireEvent.click(within(block).getByRole('button', {name: 'I have copied it'}));
  assert.equal(within(keys).queryByRole('group', {name: 'Access key'}), null);
  assert.equal(document.body.textContent?.includes(secret), false, 'the key is gone from the page once dismissed');
});

test('no expiry sends none, and the date may be at most a year ahead', async () => {
  const server = keysServer({'POST /v1/me/keys': () => ({...old, key: secret})});
  show(server);
  const keys = await card();
  await within(keys).findByText('Pipeline');
  fireEvent.click(within(keys).getByRole('button', {name: 'Make a key'}));
  const sheet = screen.getByRole('dialog');
  const date = within(sheet).getByLabelText('Expires on') as HTMLInputElement;
  assert.ok(date.min < date.max && date.max.length === 10);
  fireEvent.change(within(sheet).getByLabelText('Name'), {target: {value: 'CI'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make key'}));
  await within(keys).findByRole('group', {name: 'Access key'});
  assert.deepEqual(server.seen.find(item => item.method === 'POST')?.body, {name: 'CI', permissions: ['reports:read']});
});

test('a refusal is said in words and the sheet stays open, with nothing shown', async () => {
  show(keysServer({'POST /v1/me/keys': problem(409, 'You have as many live keys as one may have. Revoke one first', 'key_limit')}));
  const keys = await card();
  await within(keys).findByText('Pipeline');
  fireEvent.click(within(keys).getByRole('button', {name: 'Make a key'}));
  const sheet = screen.getByRole('dialog');
  fireEvent.change(within(sheet).getByLabelText('Name'), {target: {value: 'CI'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make key'}));
  await within(sheet).findByText(/as many live keys as one may have/);
  assert.equal(within(keys).queryByRole('group', {name: 'Access key'}), null);
});

test('service keys of a project are listed and made under the project\'s own route', async () => {
  const server = keysServer({'POST /v1/projects/billing/keys': () => ({...old, id: 's2', key: secret})});
  show(server, 'billing');
  const keys = await card('Service keys');
  await within(keys).findByText('Deploy');
  fireEvent.click(within(keys).getByRole('button', {name: 'Make a key'}));
  const sheet = screen.getByRole('dialog', {name: 'Make a service key'});
  assert.match(sheet.textContent ?? '', /reaches this project only/);
  fireEvent.change(within(sheet).getByLabelText('Name'), {target: {value: 'Deploy 2'}});
  fireEvent.click(within(sheet).getByRole('button', {name: 'Make key'}));
  await waitFor(() => assert.ok(server.seen.some(item => item.method === 'POST' && item.path === '/v1/projects/billing/keys')));
});
