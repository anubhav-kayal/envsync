import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApiError} from '../src/api';
import {Area} from '../src/components/Field';
import {Form, Notice} from '../src/components/Form';

test('a form disables its button and says what it is doing while it waits, then settles', async () => {
  let release: () => void = () => {};
  const settled: boolean[] = [];
  render(<Form label="Save" busy="Saving…" run={() => new Promise<void>(resolve => { release = resolve; })} settle={ok => settled.push(ok)} />);
  fireEvent.click(screen.getByRole('button', {name: 'Save'}));
  const waiting = await screen.findByRole('button', {name: 'Saving…'});
  assert.equal((waiting as HTMLButtonElement).disabled, true);
  release();
  await screen.findByRole('button', {name: 'Save'});
  assert.deepEqual(settled, [true]);
});

test('a failure is shown with a shape and a word, announced as an alert, and the button comes back', async () => {
  const settled: boolean[] = [];
  render(<Form label="Save" busy="Saving…" run={async () => { throw new ApiError(400, 'x', 'That did not work'); }} settle={ok => settled.push(ok)} />);
  fireEvent.click(screen.getByRole('button', {name: 'Save'}));
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent ?? '', /Problem\. That did not work\./);
  assert.equal(alert.querySelector('.g.miss') !== null, true);
  assert.equal((screen.getByRole('button', {name: 'Save'}) as HTMLButtonElement).disabled, false);
  assert.deepEqual(settled, [false]);
});

test('a handler can take a failure over, so no error is shown', async () => {
  const handled: unknown[] = [];
  render(<Form label="Save" busy="Saving…" run={async () => { throw new ApiError(403, 'recent_signin', 'Sign in again'); }} handle={error => { handled.push(error); return true; }} />);
  fireEvent.click(screen.getByRole('button', {name: 'Save'}));
  await waitFor(() => assert.equal(handled.length, 1));
  assert.equal(screen.queryByRole('alert'), null);
});

test('a notice names its kind in words, and only an error interrupts', () => {
  render(<><Notice kind="ok">Saved.</Notice><Notice kind="info">Heads up.</Notice></>);
  assert.equal(screen.getAllByRole('status').length, 2);
  assert.match(document.body.textContent ?? '', /Done\. Saved\./);
  assert.match(document.body.textContent ?? '', /Note\. Heads up\./);
});

test('a multi-line box is labelled, keeps its line breaks, and says what is wrong', () => {
  const {container} = render(<Area label="Value" error="Too long." hint="Any text." defaultValue={'a\nb'} />);
  const box = screen.getByLabelText('Value') as HTMLTextAreaElement;
  assert.equal(box.value, 'a\nb');
  assert.equal(box.getAttribute('aria-invalid'), 'true');
  assert.match(box.getAttribute('aria-describedby') ?? '', /error.*hint/);
  assert.ok(container.querySelector('.hint.err'));
});
