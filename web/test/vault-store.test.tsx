import {act, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const typed = 'canary-r3v13wd0';
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const save = 'PATCH /v1/projects/billing/environments/staging/values';
const stamp = (n: number) => '2026-01-0' + n + 'T10:00:00.000000Z';
const names = {revision: 4, names: [{name: 'TOKEN', portable: true, updatedAt: stamp(1)}, {name: 'API_KEY', portable: true, updatedAt: stamp(2)}]};

function show(extra: Record<string, unknown> = {}) {
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': names,
    ...extra,
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const sheet = () => within(document.querySelector('.sheet') as HTMLElement);

async function edit(name: string, value: string) {
  fireEvent.click(await screen.findByRole('button', {name: 'Edit the value in ' + name}));
  fireEvent.change(await screen.findByLabelText('Value'), {target: {value}});
  fireEvent.click(sheet().getByRole('button', {name: 'Keep this edit'}));
  await settle();
}
async function review() {
  await screen.findByText('TOKEN');
  await edit('TOKEN', typed);
  fireEvent.click(screen.getByRole('button', {name: 'Remove API_KEY'}));
  fireEvent.click(screen.getByRole('button', {name: 'Review and store'}));
  return screen.findByRole('dialog', {name: 'Review changes to staging'});
}

test('the review lists each change by name with a word, never a value, and stores nothing until asked', async () => {
  const server = show({[save]: {revision: 5, keys: 1, size: 10}});
  const dialog = await review();
  const items = [...dialog.querySelectorAll('li')].map(item => item.textContent ?? '');
  assert.equal(items.length, 2);
  assert.ok(items[0]?.startsWith('API_KEYTo be removed'), items[0]);
  assert.ok(items[1]?.startsWith('TOKENTo be changed'), items[1]);
  assert.ok(!dialog.textContent?.includes(typed));
  assert.ok(!server.paths().includes(save));
  assert.ok(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
});

const refs = (...lines: number[]) => lines.map(line => ({file: 'src/token.ts', line, column: 1}));
const withReaders = (items: unknown[]) => ({'GET /v1/projects/billing/variables': {scan: null, environments: [], olderCli: false, total: items.length, items}});

test('the review says for each change which targets it reaches and which files read the name', async () => {
  show({...withReaders([{key: 'TOKEN', references: [...refs(3, 9, 14, 20), {file: 'src/other.ts', line: 1}]}]),
    'GET /v1/projects/billing/environments': {items: [{...env, targets: ['web/staging', 'api/staging']}]}});
  const dialog = await review();
  await waitFor(() => assert.doesNotMatch(dialog.textContent ?? '', /Reading where it is used/));
  const [removed, changed] = [...dialog.querySelectorAll('li')].map(item => item.textContent ?? '');
  assert.match(changed ?? '', /Reaches web\/staging, api\/staging\. Read by src\/token\.ts:3, src\/token\.ts:9, src\/token\.ts:14 and 2 more\./);
  assert.match(removed ?? '', /Reaches web\/staging, api\/staging\. No scanned file reads this name\./);
});

test('without targets or a readable scan the review says so, and storing still works', async () => {
  const server = show({'GET /v1/projects/billing/variables': problem(500, 'The server could not complete this request.'), [save]: {revision: 5, keys: 1, size: 10}});
  const dialog = await review();
  await waitFor(() => assert.match(dialog.textContent ?? '', /Where it is used could not be read\./));
  assert.match(dialog.textContent ?? '', /No targets are set for staging\./);
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await waitFor(() => assert.ok(server.paths().includes(save)));
});

test('storing sends the changes at the revision the page saw, then clears the rail and says how many', async () => {
  const server = show({[save]: {revision: 5, keys: 1, size: 10}});
  const dialog = await review();
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await waitFor(() => assert.ok(server.paths().includes(save)));
  const sent = server.seen.find(item => item.method === 'PATCH')!;
  assert.deepEqual(sent.body, {set: {TOKEN: typed}, remove: ['API_KEY']});
  assert.equal(sent.headers['If-Match'], '"4"');
  await settle();
  assert.equal(screen.queryByRole('dialog'), null);
  assert.match(document.body.textContent ?? '', /Stored 2 changes in staging\./);
  assert.equal(within(document.querySelector('.toasts') as HTMLElement).getByRole('link', {name: 'See it in activity'}).getAttribute('href'), '#/project/billing/activity?action=values.saved&revision=5&environment=staging');
  assert.match(screen.getByRole('complementary', {name: 'Pending edits in staging'}).textContent ?? '', /Nothing is waiting/);
  assert.ok(!document.body.innerHTML.includes(typed), 'the stored value is not left in the page');
});

test('a refused save says why and keeps every edit waiting', async () => {
  show({[save]: problem(413, 'An environment holds at most 4 MiB of names and values', 'too_large')});
  const dialog = await review();
  fireEvent.click(within(dialog).getByRole('button', {name: 'Store 2 changes'}));
  await screen.findByText(/at most 4 MiB/);
  fireEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}));
  await settle();
  assert.match(screen.getByRole('complementary', {name: 'Pending edits in staging'}).textContent ?? '', /2 edits in staging/);
});
