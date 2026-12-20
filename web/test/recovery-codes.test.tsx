import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RecoveryCodes} from '../src/components/RecoveryCodes';
import {fakeServer, withServices} from '../test-support/fake';

const codes = ['aaaa-1111-bbbb-2222', 'cccc-3333-dddd-4444'];

function setup(onDone?: () => void) {
  const saved: [string, string][] = [];
  render(withServices(<RecoveryCodes codes={codes} onDone={onDone} />, {fetch: fakeServer({}).fetch, download: (name, text) => saved.push([name, text])}));
  return saved;
}

test('the codes are listed once, with a plain warning that they are not shown again', () => {
  setup();
  const group = screen.getByRole('group', {name: 'Recovery codes'});
  assert.match(group.textContent ?? '', /not shown again/);
  assert.deepEqual([...group.querySelectorAll('li')].map(item => item.textContent), codes);
});

test('download saves them as a text file, one per line', () => {
  const saved = setup();
  fireEvent.click(screen.getByRole('button', {name: 'Download as a text file'}));
  assert.deepEqual(saved, [['envsync-recovery-codes.txt', codes.join('\n') + '\n']]);
});

test('copy puts them on the clipboard and says so', async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async (text: string) => { written.push(text); }}});
  setup();
  fireEvent.click(screen.getByRole('button', {name: 'Copy all'}));
  await screen.findByRole('button', {name: 'Copied'});
  assert.deepEqual(written, [codes.join('\n') + '\n']);
});

test('a refused copy says to select them by hand', async () => {
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async () => { throw new Error('no'); }}});
  setup();
  fireEvent.click(screen.getByRole('button', {name: 'Copy all'}));
  await screen.findByRole('button', {name: /select them by hand/});
});

test('the done button appears only when asked for, and reports', async () => {
  let done = 0;
  setup(() => { done += 1; });
  fireEvent.click(screen.getByRole('button', {name: 'I have saved them'}));
  await waitFor(() => assert.equal(done, 1));
});
