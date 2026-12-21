import {act, fireEvent, render, screen, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const secret = 'canary-1mp0rt3d';
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};

function show() {
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: [{name: 'TOKEN', portable: true}, {name: 'API_KEY', portable: true}]},
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
  return server;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const sheet = () => within(document.querySelector('.sheet') as HTMLElement);
async function open(text: string) {
  await screen.findByText('TOKEN');
  fireEvent.click(screen.getByRole('button', {name: 'Import .env'}));
  fireEvent.change(await screen.findByLabelText('Dotenv text'), {target: {value: text}});
}

test('an unquoted # is flagged before import, by line and name, and held back until the person agrees', async () => {
  show();
  await open('NEW_ONE=plain\nTOKEN=' + secret + '#tail\nBAD=$HOME/x\n');
  const flagged = screen.getByRole('list', {name: 'Lines to check'}).textContent ?? '';
  assert.match(flagged, /Line 2: TOKEN has a # with no space before it/);
  assert.match(flagged, /Line 3: BAD is not plain dotenv/);
  assert.ok(!(sheet().getByRole('list', {name: 'Names to add'}).textContent ?? '').includes(secret) && !flagged.includes(secret), 'the preview never shows a value');
  assert.deepEqual([...screen.getByRole('list', {name: 'Names to add'}).querySelectorAll('li')].map(item => item.textContent), ['NEW_ONETo be added']);
  assert.match(document.body.textContent ?? '', /kept only up to the #/);
  fireEvent.click(screen.getByLabelText('Also add the names whose value has an unquoted #'));
  assert.deepEqual([...screen.getByRole('list', {name: 'Names to add'}).querySelectorAll('li')].map(item => item.textContent), ['NEW_ONETo be added', 'TOKENReplaces the stored value']);
});

test('importing adds pending edits by name, replacing a stored value only as an edit, and stores nothing', async () => {
  const server = show();
  await open('NEW_ONE=plain\nAPI_KEY="two\\nlines"\n');
  fireEvent.click(sheet().getByRole('button', {name: 'Add 2 edits'}));
  await settle();
  assert.equal(screen.queryByRole('dialog'), null);
  const rail = screen.getByRole('complementary', {name: 'Pending edits in staging'});
  assert.match(rail.textContent ?? '', /2 edits in staging/);
  assert.match(rail.textContent ?? '', /API_KEY.*To be changed/);
  assert.match(rail.textContent ?? '', /NEW_ONE.*To be added/);
  assert.ok(!server.paths().some(path => path.startsWith('PATCH')));
});

test('a chosen file is read into the box, and an empty import is refused', async () => {
  show();
  await open('');
  fireEvent.click(sheet().getByRole('button', {name: 'Add 0 edits'}));
  await screen.findByText(/nothing to add yet/);
  const file = new File(['FROM_FILE=1\n'], '.env', {type: 'text/plain'});
  fireEvent.change(screen.getByLabelText('Or choose a file'), {target: {files: [file]}});
  await settle();
  assert.equal((screen.getByLabelText('Dotenv text') as HTMLTextAreaElement).value, 'FROM_FILE=1\n');
});
