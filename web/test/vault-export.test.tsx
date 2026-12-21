import {act, fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {problem, withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';
import {parseDotenv} from '../../src/dotenv.mjs';

const awkward = {PLAIN: 'canary-3xp0rt', MULTI: 'one\ntwo "quoted"', DOLLAR: 'a $HOME \\ b # c', EMPTY: ''};
const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 4};
const values = 'GET /v1/projects/billing/environments/staging/values?format=json';

function show(extra: Record<string, unknown> = {}) {
  const downloads: {name: string; text: string}[] = [];
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: Object.keys(awkward).map(name => ({name, portable: true}))},
    [values]: {revision: 4, values: awkward},
    ...extra,
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>,
    {fetch: server.fetch, download: (name, text) => { downloads.push({name, text}); }}));
  return {server, downloads};
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

test('download reads the environment once and every value reads back unchanged from the file', async () => {
  const {server, downloads} = show();
  await screen.findByText('PLAIN');
  fireEvent.click(screen.getByRole('button', {name: 'Download .env'}));
  await waitFor(() => assert.equal(downloads.length, 1));
  assert.equal(downloads[0]!.name, 'staging.env');
  const back = parseDotenv(downloads[0]!.text);
  assert.deepEqual(back.findings, []);
  assert.deepEqual(Object.fromEntries(back.values), awkward);
  fireEvent.click(screen.getByRole('button', {name: 'Download .env'}));
  await settle();
  assert.equal(server.paths().filter(path => path === values).length, 1, 'the second export reuses the read');
  assert.ok(!document.body.innerHTML.includes('canary-3xp0rt'), 'exporting does not show a value on the page');
});

test('copy all puts the dotenv text on the clipboard and says what it left out', async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async (text: string) => { copied.push(text); }}, configurable: true});
  show();
  await screen.findByText('PLAIN');
  fireEvent.click(screen.getByRole('button', {name: 'Copy all'}));
  await waitFor(() => assert.equal(copied.length, 1));
  assert.deepEqual(Object.fromEntries(parseDotenv(copied[0]!).values), awkward);
  await screen.findByText(/Copied 4 values as dotenv text\. Waiting edits are not included/);
});

test('an export that needs the second factor opens the check and shows nothing when it is refused', async () => {
  const {downloads} = show({[values]: problem(403, 'Check it is you with your second factor to do this', 'verify_required')});
  await screen.findByText('PLAIN');
  fireEvent.click(screen.getByRole('button', {name: 'Download .env'}));
  await screen.findByRole('dialog', {name: 'Check it is you'});
  assert.equal(downloads.length, 0);
});

test('the download says its file is for an env loader and not for sourcing in a shell', async () => {
  show();
  await screen.findByText('PLAIN');
  assert.match(document.body.textContent ?? '', /for an env loader such as node --env-file or a dotenv library\. It is not for sourcing in a shell\./);
});
