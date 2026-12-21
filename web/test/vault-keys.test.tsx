import {act, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const save = 'PATCH /v1/projects/billing/environments/staging/values';

function show(targets: string[] = []) {
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [{...env, targets}]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: [{name: 'TOKEN', portable: true}, {name: 'API_KEY', portable: true}]},
    [save]: {revision: 5, keys: 1, size: 9},
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const ctrlEnter = (target: Element) => fireEvent.keyDown(target, {key: 'Enter', ctrlKey: true});

test('Ctrl+Enter opens the review when edits wait, and does nothing when none do', async () => {
  show();
  await screen.findByText('TOKEN');
  ctrlEnter(screen.getByRole('button', {name: 'Remove TOKEN'}));
  assert.equal(screen.queryByRole('dialog'), null);
  fireEvent.click(screen.getByRole('button', {name: 'Remove TOKEN'}));
  ctrlEnter(screen.getByRole('button', {name: 'Undo the removal of TOKEN'}));
  await screen.findByRole('dialog', {name: 'Review changes to staging'});
});

test('Command+Enter in the review stores, and in the edit box it keeps the edit instead of opening the review', async () => {
  const server = show();
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Edit the value in TOKEN'}));
  const box = await screen.findByLabelText('Value');
  fireEvent.change(box, {target: {value: 'canary-k3yb04rd'}});
  fireEvent.keyDown(box, {key: 'Enter', metaKey: true});
  await settle();
  assert.equal(screen.queryByRole('dialog'), null, 'the edit was kept and its sheet closed, with no review opened');
  assert.match(screen.getByRole('complementary', {name: 'Pending edits in staging'}).textContent ?? '', /TOKEN.*To be changed/);
  ctrlEnter(screen.getByRole('button', {name: 'Undo the change to TOKEN'}));
  const review = await screen.findByRole('dialog', {name: 'Review changes to staging'});
  fireEvent.keyDown(within(review).getByRole('list'), {key: 'Enter', metaKey: true});
  await waitFor(() => assert.ok(server.paths().includes(save)));
});

test('Use from a job shows the commands for this environment, with the key only by the name of its variable', async () => {
  show();
  await screen.findByText('TOKEN');
  const panel = screen.getByRole('region', {name: 'Use from a job'});
  const text = panel.textContent ?? '';
  assert.match(text, /envsync pull --address http:\/\/localhost:8080 --project billing --environment staging --out \.env/);
  assert.match(text, /envsync run --pull .* -- npm start/);
  assert.match(text, /curl -sS -H "Authorization: Bearer \$ENVSYNC_ACCESS_KEY" "http:\/\/localhost:8080\/v1\/projects\/billing\/environments\/staging\/values\?format=dotenv"/);
  assert.ok(!/esk1_/.test(text));
  assert.ok(!/next release/i.test(text), 'both commands exist now, so nothing is marked as coming');
  assert.match(text, /envsync run --pull --address http:\/\/localhost:8080 --project billing --vault-environment staging --component COMPONENT --environment ENVIRONMENT -- npm start/);
});

test('Use from a job says the written file is for an env loader and not for sourcing in a shell', async () => {
  show();
  await screen.findByText('TOKEN');
  assert.match(screen.getByRole('region', {name: 'Use from a job'}).textContent ?? '', /for an env loader, such as node --env-file or a dotenv library\. Do not source it in a shell/);
});

test('Use from a job names the contract target of the environment in the run command', async () => {
  show(['web/production']);
  await screen.findByText('TOKEN');
  const text = screen.getByRole('region', {name: 'Use from a job'}).textContent ?? '';
  assert.match(text, /envsync run --pull --address http:\/\/localhost:8080 --project billing --vault-environment staging --component web --environment production -- npm start/);
  assert.match(text, /contract of web\/production/);
});
