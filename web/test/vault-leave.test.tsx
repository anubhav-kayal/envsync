import {act, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {useRoute} from '../src/router';
import {LeaveGuard} from '../src/routes/LeaveGuard';
import {Project} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {withServices} from '../test-support/fake';
import {projectServer, record} from '../test-support/project';

const env = {slug: 'staging', name: 'staging', position: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: 'u1', targets: [], keys: 2};
const home = '#/project/billing/values/staging';

function show() {
  window.location.hash = home;
  const server = projectServer({
    'GET /v1/projects/billing': {...record, role: 'owner'},
    'GET /v1/projects/billing/environments': {items: [env]},
    'GET /v1/projects/billing/environments/staging/values?format=names': {revision: 4, names: [{name: 'TOKEN', portable: true}, {name: 'API_KEY', portable: true}]},
  });
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab="values" selected="staging" /></ReauthProvider></ToastProvider>, {fetch: server.fetch}));
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const move = async (to: string) => { window.location.hash = to; await settle(); };
async function wait() {
  await screen.findByText('TOKEN');
  await settle();
  fireEvent.click(screen.getByRole('button', {name: 'Remove TOKEN'}));
}

test('leaving with pending edits asks first, and Stay keeps the page and the edits', async () => {
  show();
  await wait();
  await move('#/elsewhere');
  const ask = await screen.findByRole('dialog', {name: 'Leave without storing?'});
  assert.match(ask.textContent ?? '', /1 edit in staging is not stored yet/);
  assert.equal(window.location.hash, home, 'the address was put back');
  fireEvent.click(within(ask).getByRole('button', {name: 'Stay and keep editing'}));
  await settle();
  assert.equal(screen.queryByRole('dialog'), null);
  assert.match(screen.getByRole('complementary', {name: 'Pending edits in staging'}).textContent ?? '', /1 edit in staging/);
});

test('Leave drops the edits and goes where the person was heading', async () => {
  show();
  await wait();
  await move('#/elsewhere');
  fireEvent.click(await screen.findByRole('button', {name: 'Leave and drop the edit'}));
  await waitFor(() => assert.equal(window.location.hash, '#/elsewhere'));
});

test('with nothing waiting there is no question, and closing the tab is not interrupted', async () => {
  show();
  await screen.findByText('TOKEN');
  await settle();
  const quiet = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(quiet);
  assert.equal(quiet.defaultPrevented, false);
  await move('#/elsewhere');
  assert.equal(screen.queryByRole('dialog'), null);
});

test('closing the tab with edits waiting asks through the browser', async () => {
  show();
  await wait();
  const closing = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(closing);
  assert.equal(closing.defaultPrevented, true);
});

test('a router that listens to the address never shows the new page while the question is open', async () => {
  function Probe() { return <><p data-testid="route">{useRoute().segments.join('/')}</p><LeaveGuard count={2} where="staging" /></>; }
  window.location.hash = '#/here';
  render(<Probe />);
  await move('#/there');
  assert.equal(screen.getByTestId('route').textContent, 'here');
  assert.equal(window.location.hash, '#/here');
  fireEvent.click(await screen.findByRole('button', {name: 'Leave and drop 2 edits'}));
  await waitFor(() => assert.equal(screen.getByTestId('route').textContent, 'there'));
});

test('Back with edits waiting asks first and leaves no extra history entry, and Leave takes the one step back', async () => {
  window.location.hash = '#/before';
  await settle();
  show();
  await wait();
  await settle();
  const entries = window.history.length;
  window.history.back();
  await settle();
  const ask = await screen.findByRole('dialog', {name: 'Leave without storing?'});
  assert.equal(window.location.hash, home, 'the page stays where it was');
  assert.equal(window.history.length, entries, 'the held step added no entry');
  fireEvent.click(within(ask).getByRole('button', {name: 'Leave and drop the edit'}));
  await waitFor(() => assert.equal(window.location.hash, '#/before'));
  assert.equal(window.history.length, entries, 'leaving was one step through history, not a new entry');
});

test('history entries are numbered by when they were made, not counted, so a full history list (the browser keeps 50) still tells which way a step went', async () => {
  const at = () => (window.history.state as {envsyncAt: number} | null)?.envsyncAt ?? 0;
  window.location.hash = '#/first';
  await settle();
  const first = at();
  window.location.hash = '#/second';
  await settle();
  assert.ok(first > window.history.length, 'not a count of entries');
  assert.ok(at() > first, 'a later entry has a higher number');
});

test('an entry with no number (made before numbering, or by another page) reached by Back never steps the wrong way', async () => {
  function Probe() { return <><p data-testid="route">{useRoute().segments.join('/')}</p><LeaveGuard count={2} where="staging" /></>; }
  window.history.pushState(null, '', '#/old');
  window.location.hash = '#/here';
  await settle();
  render(<Probe />);
  window.history.back();
  await settle();
  const ask = await screen.findByRole('dialog', {name: 'Leave without storing?'});
  assert.equal(window.location.hash, '#/here', 'the page stays where it was, not one entry further back');
  assert.equal(screen.getByTestId('route').textContent, 'here');
  fireEvent.click(within(ask).getByRole('button', {name: 'Leave and drop 2 edits'}));
  await waitFor(() => assert.equal(screen.getByTestId('route').textContent, 'old'));
});
