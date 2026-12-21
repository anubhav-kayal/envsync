import {render, screen, fireEvent, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Find} from '../src/routes/Find';
import type {FindAnswer} from '../src/types';
import {fakeServer, problem, withServices} from '../test-support/fake';
import {variables} from '../test-support/project';

const cells = variables.items[0]!.cells;
const answer = {
  items: [
    {project: {id: 'billing', name: 'Billing', organizationId: 'o1', workspaceId: 'w1'}, scan: {id: 's2', receivedAt: new Date(Date.now() - 600000).toISOString()},
      environments: ['development', 'production', 'staging'], moreMatches: 3,
      matches: [{key: 'DATABASE_URL', state: 'missing', differs: true, cells}, {key: 'DATABASE_POOL', state: 'present', differs: false, cells: {}}]},
    {project: {id: 'search', name: 'Search', organizationId: 'o1', workspaceId: 'w1'}, scan: {id: 's9', receivedAt: new Date().toISOString()},
      environments: ['production'], moreMatches: 0, matches: [{key: 'DATABASE_HOST', state: 'untracked', differs: false, cells: {production: null}}]},
  ],
  truncated: false,
} as FindAnswer;

function show(query: string, extra: Record<string, unknown> = {}) {
  const server = fakeServer({'GET /v1/find?q=DATABASE': answer, ...extra});
  render(withServices(<Find query={query} />, {fetch: server.fetch}));
  return server;
}

test('results are grouped by project, each name shows its state in every environment, and a name opens that project with it selected', async () => {
  const server = show('DATABASE');
  const billing = await screen.findByRole('region', {name: 'Billing'});
  assert.deepEqual(server.paths(), ['GET /v1/find?q=DATABASE']);
  assert.ok(screen.getByRole('region', {name: 'Search'}));
  const first = within(billing).getAllByRole('link').find(link => link.textContent?.startsWith('DATABASE_URL'))!;
  assert.equal(first.getAttribute('href'), '#/project/billing/variables/DATABASE_URL');
  assert.match(first.textContent ?? '', /development Present.*staging Present.*production Missing.*Differs/);
  assert.match(billing.textContent ?? '', /Last report 10 min ago/);
  assert.match(billing.textContent ?? '', /and 3 more names in this project/);
  assert.match(screen.getByRole('region', {name: 'Search'}).textContent ?? '', /production Not tracked/);
});

test('the arrow keys move between results, from the search box to the first and back up', async () => {
  show('DATABASE');
  await screen.findByRole('region', {name: 'Billing'});
  const box = screen.getByRole('searchbox', {name: 'Variable name'});
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a.hit')];
  assert.equal(links.length, 3);
  box.focus();
  fireEvent.keyDown(box, {key: 'ArrowDown'});
  assert.equal(document.activeElement, links[0]);
  fireEvent.keyDown(links[0]!, {key: 'ArrowDown'});
  assert.equal(document.activeElement, links[1]);
  fireEvent.keyDown(links[1]!, {key: 'ArrowDown'});
  fireEvent.keyDown(links[2]!, {key: 'ArrowDown'});
  assert.equal(document.activeElement, links[2], 'the last result stays put');
  fireEvent.keyDown(links[2]!, {key: 'ArrowUp'});
  assert.equal(document.activeElement, links[1]);
});

test('searching again goes to the find address, and a name with other characters is explained without asking the server', async () => {
  const server = show('db$');
  await screen.findByText(/letters, digits and underscores only/);
  assert.deepEqual(server.paths(), []);
  fireEvent.change(screen.getByRole('searchbox', {name: 'Variable name'}), {target: {value: ' REDIS '}});
  fireEvent.submit(screen.getByRole('search'));
  assert.equal(window.location.hash, '#/find?q=REDIS');
});

test('no match, a left-out project and a refusal each say what happened', async () => {
  show('DATABASE', {'GET /v1/find?q=DATABASE': {items: [], truncated: true}});
  await screen.findByText('No project has a name like DATABASE');
  assert.match(document.body.textContent ?? '', /more projects than one search reads/);
  document.body.innerHTML = '';
  show('DATABASE', {'GET /v1/find?q=DATABASE': problem(429, 'Too many requests.', 'rate_limited', {'retry-after': '12'})});
  assert.match((await screen.findByRole('alert')).textContent ?? '', /Try again in 12 seconds/);
});
