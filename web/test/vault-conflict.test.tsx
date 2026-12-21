import {act, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const typed = 'canary-c0nfl1ct';
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const save = 'PATCH /v1/projects/billing/environments/staging/values';
const stamp = (n: number) => '2026-01-0' + n + 'T10:00:00.000000Z';
const listed = (revision: number, tokenStamp: number, apiStamp = 2) => ({revision, names: [{name: 'TOKEN', portable: true, updatedAt: stamp(tokenStamp)}, {name: 'API_KEY', portable: true, updatedAt: stamp(apiStamp)}]});

/** The names are read once as stored at revision 4; after the first refused save they are the newer ones given. */
function show(after: unknown, answers: unknown[]) {
  let refused = false;
  let at = 0;
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': () => refused ? after : listed(4, 1),
    [save]: () => {
      const answer = answers[at++];
      if (answer instanceof Response && answer.status === 412) refused = true;
      return answer;
    },
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const sheet = () => within(document.querySelector('.sheet') as HTMLElement);
const stale = () => problem(412, 'This environment changed since you read it', 'revision_stale', {etag: '"5"'});
const sent = (server: ReturnType<typeof show>) => server.seen.filter(item => item.method === 'PATCH');

async function conflicted() {
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Edit the value in TOKEN'}));
  fireEvent.change(await screen.findByLabelText('Value'), {target: {value: typed}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await settle();
  fireEvent.click(screen.getByRole('button', {name: 'Remove API_KEY'}));
  fireEvent.click(screen.getByRole('button', {name: 'Review and store'}));
  const dialog = await screen.findByRole('dialog', {name: 'Review changes to staging'});
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await screen.findByText(/staging moved to revision 5 while you were editing/);
  return dialog;
}

test('only overlapping keys need a choice after a conflict, and the rest are stored on top of the new revision', async () => {
  const server = show(listed(5, 3), [stale(), Response.json({revision: 6, keys: 1, size: 9})]);
  const dialog = await conflicted();
  const groups = dialog.querySelectorAll('fieldset');
  assert.equal(groups.length, 1, 'TOKEN was changed by someone else; API_KEY was not');
  assert.match(groups[0]!.textContent ?? '', /TOKEN was changed by someone else as well/);
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await screen.findByText(/Choose what to keep for each name/);
  assert.equal(sent(server).length, 1, 'nothing is sent until the overlap is chosen');
  fireEvent.click(within(dialog).getByLabelText('Keep my edit'));
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await waitFor(() => assert.equal(sent(server).length, 2));
  assert.deepEqual(sent(server)[1]!.body, {set: {TOKEN: typed}, remove: ['API_KEY']});
  assert.equal(sent(server)[1]!.headers['If-Match'], '"5"');
});

test('keeping what is stored drops that edit and stores the rest', async () => {
  const server = show(listed(5, 3), [stale(), Response.json({revision: 6, keys: 1, size: 9})]);
  const dialog = await conflicted();
  fireEvent.click(within(dialog).getByLabelText('Keep what is stored'));
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 1 change'}));
  await waitFor(() => assert.equal(sent(server).length, 2));
  assert.deepEqual(sent(server)[1]!.body, {remove: ['API_KEY']});
  await settle();
  assert.match(document.body.textContent ?? '', /Stored 1 change in staging\./);
  assert.ok(!document.body.innerHTML.includes(typed));
});

test('when nothing the person edited was touched there is no choice, and storing again just works', async () => {
  const server = show(listed(5, 1, 2), [stale(), Response.json({revision: 6, keys: 1, size: 9})]);
  const dialog = await conflicted();
  assert.equal(dialog.querySelectorAll('fieldset').length, 0);
  assert.match(dialog.textContent ?? '', /None of your names changed there/);
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await waitFor(() => assert.equal(sent(server).length, 2));
  assert.equal(sent(server)[1]!.headers['If-Match'], '"5"');
});

test('a name removed by someone else counts as touched', async () => {
  const gone = {revision: 5, names: [{name: 'API_KEY', portable: true, updatedAt: stamp(2)}]};
  const server = show(gone, [stale(), Response.json({revision: 6, keys: 1, size: 9})]);
  const dialog = await conflicted();
  assert.equal(dialog.querySelectorAll('fieldset').length, 1);
  fireEvent.click(within(dialog).getByLabelText('Keep what is stored'));
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 1 change'}));
  await waitFor(() => assert.equal(sent(server).length, 2));
  assert.deepEqual(sent(server)[1]!.body, {remove: ['API_KEY']});
});
