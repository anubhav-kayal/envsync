import {render, screen, fireEvent, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Shell} from '../src/components/Shell';
import type {FindAnswer} from '../src/types';

const item = (id: string, name: string, keys: string[]) => ({project: {id, name, organizationId: 'o1', workspaceId: 'w1'}, scan: {id: 's', receivedAt: new Date().toISOString()},
  environments: ['production'], moreMatches: 0, matches: keys.map(key => ({key, state: 'present' as const, differs: false, cells: {}}))});
const answer: FindAnswer = {items: [item('billing', 'Billing', ['DATABASE_URL', 'DATABASE_POOL']), item('search', 'Search', ['DATABASE_HOST'])], truncated: false};

function field(lookup?: (query: string) => Promise<FindAnswer>, sent: string[] = []) {
  render(<Shell crumbs={[{label: 'Directory'}]} user="Ola Owner" onFind={query => sent.push(query)} findHref="#/find" lookup={lookup}><h1>Page</h1></Shell>);
  return screen.getByRole('searchbox', {name: 'Find a variable in any project'});
}

test('typing a name lists matching variables under the field, grouped by project, and asks the server once the typing pauses', async () => {
  const asked: string[] = [];
  const box = field(async query => { asked.push(query); return answer; });
  fireEvent.change(box, {target: {value: 'DAT'}});
  fireEvent.change(box, {target: {value: 'DATABASE'}});
  const list = await screen.findByRole('listbox', {name: 'Matching variables'});
  assert.deepEqual(asked, ['DATABASE']);
  assert.deepEqual([...list.querySelectorAll('li')].map(li => li.textContent), ['Billing', 'DATABASE_URL', 'DATABASE_POOL', 'Search', 'DATABASE_HOST']);
  assert.equal(screen.getAllByRole('option').length, 3);
});

test('the arrow keys choose a match and Enter opens that variable in its project', async () => {
  const sent: string[] = [];
  const box = field(async () => answer, sent);
  fireEvent.change(box, {target: {value: 'DATABASE'}});
  await screen.findByRole('listbox');
  fireEvent.keyDown(box, {key: 'ArrowDown'});
  fireEvent.keyDown(box, {key: 'ArrowDown'});
  assert.equal(box.getAttribute('aria-activedescendant'), screen.getAllByRole('option')[1]?.id);
  assert.equal(screen.getAllByRole('option')[1]?.getAttribute('aria-selected'), 'true');
  fireEvent.submit(box.closest('form') as Element);
  assert.equal(window.location.hash, '#/project/billing/variables/DATABASE_POOL');
  assert.deepEqual(sent, [], 'the Find screen is not opened');
});

test('Enter with nothing chosen opens the Find screen, and Escape closes the list', async () => {
  const sent: string[] = [];
  const box = field(async () => answer, sent);
  fireEvent.change(box, {target: {value: 'DATABASE'}});
  await screen.findByRole('listbox');
  fireEvent.keyDown(box, {key: 'Escape'});
  assert.equal(screen.queryByRole('listbox'), null);
  fireEvent.submit(box.closest('form') as Element);
  assert.deepEqual(sent, ['DATABASE']);
});

test('a name the server would refuse is not looked up, and a failing lookup shows no list', async () => {
  let asked = 0;
  const box = field(async () => { asked++; throw new Error('down'); });
  fireEvent.change(box, {target: {value: 'db-url'}});
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(asked, 0);
  fireEvent.change(box, {target: {value: 'db_url'}});
  await waitFor(() => assert.equal(asked, 1));
  assert.equal(screen.queryByRole('listbox'), null);
});

test('the field points at its list only while the list exists, so no attribute names a missing element', async () => {
  const box = field(async () => answer);
  assert.equal(box.getAttribute('aria-controls'), null);
  fireEvent.change(box, {target: {value: 'DATABASE'}});
  const list = await screen.findByRole('listbox', {name: 'Matching variables'});
  assert.equal(box.getAttribute('aria-controls'), list.id);
  fireEvent.keyDown(box, {key: 'Escape'});
  assert.equal(box.getAttribute('aria-controls'), null);
});
