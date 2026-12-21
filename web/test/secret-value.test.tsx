import {fireEvent, render, screen} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PendingBar} from '../src/components/PendingBar';
import {SecretValue} from '../src/components/SecretValue';

const secret = 'postgres://app:hunter2@db.example.test/billing';

test('a hidden value is a mask: the value is nowhere in the page, and the state is a shape plus a word', () => {
  const {container} = render(<SecretValue lane="staging" mode="masked" value={secret} />);
  assert.ok(!container.textContent?.includes('hunter2'), 'the value is not rendered while hidden');
  assert.ok(!container.innerHTML.includes('hunter2'), 'nor in any attribute');
  assert.match(container.textContent ?? '', /^staging.*••••.*Hidden.*Reveal/);
  assert.ok(container.querySelector('.secret.masked'));
  assert.ok(container.querySelector('.st .g[aria-hidden="true"]'), 'a shape beside the word');
});

test('the mask is the same length for a short value and a long one', () => {
  const dots = (value: string) => render(<SecretValue lane="a" mode="masked" value={value} />).container.querySelector('.secret')?.textContent;
  assert.equal(dots('x'), dots('x'.repeat(500)));
});

test('revealing asks the parent, and says so while it works', () => {
  let asked = 0;
  const {rerender} = render(<SecretValue lane="staging" mode="masked" onReveal={() => { asked += 1; }} />);
  fireEvent.click(screen.getByRole('button', {name: 'Reveal the value in staging'}));
  assert.equal(asked, 1);
  rerender(<SecretValue lane="staging" mode="masked" busy onReveal={() => { asked += 1; }} />);
  const button = screen.getByRole('button', {name: 'Reveal the value in staging'}) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Revealing…');
});

test('a revealed value is shown with Copy, Edit and Hide, each naming its environment', () => {
  const calls: string[] = [];
  render(<SecretValue lane="production" mode="revealed" value={secret} onEdit={() => calls.push('edit')} onHide={() => calls.push('hide')} />);
  assert.ok(screen.getByText(secret));
  assert.match(document.querySelector('.rowx')?.textContent ?? '', /Shown/);
  fireEvent.click(screen.getByRole('button', {name: 'Edit the value in production'}));
  fireEvent.click(screen.getByRole('button', {name: 'Hide the value in production'}));
  assert.deepEqual(calls, ['edit', 'hide']);
});

test('copy writes the value and says it was copied, or that copying failed', async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async (text: string) => { written.push(text); }}});
  render(<SecretValue lane="production" mode="revealed" value={secret} />);
  fireEvent.click(screen.getByRole('button', {name: 'Copy the value in production'}));
  await screen.findByText('Copied');
  assert.deepEqual(written, [secret]);
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async () => { throw new Error('no'); }}});
  fireEvent.click(screen.getByRole('button', {name: 'Copy the value in production'}));
  await screen.findByText('Copy failed');
});

test('an edited value is marked Edited with a diamond and can be undone', () => {
  let undone = 0;
  const {container} = render(<SecretValue lane="production" mode="edited" value="postgres://new" onUndo={() => { undone += 1; }} />);
  assert.ok(container.querySelector('.secret.edited'));
  assert.ok(container.querySelector('.st.diff .g.diff'));
  assert.match(container.textContent ?? '', /Edited/);
  fireEvent.click(screen.getByRole('button', {name: 'Undo the edit in production'}));
  assert.equal(undone, 1);
});

test('the pending bar counts the edits in words, reviews on request, and is absent with none', () => {
  let reviewed = 0;
  const {container, rerender} = render(<PendingBar count={2} where="production" onReview={() => { reviewed += 1; }} />);
  assert.equal(screen.getByRole('status').textContent, '2 edits in production, not stored yetReview and store');
  fireEvent.click(screen.getByRole('button', {name: 'Review and store'}));
  assert.equal(reviewed, 1);
  rerender(<PendingBar count={1} where="staging" onReview={() => {}} />);
  assert.match(container.textContent ?? '', /^1 edit in staging/);
  rerender(<PendingBar count={0} where="staging" onReview={() => {}} />);
  assert.equal(container.textContent, '');
});

test('the pending bar disables its button and says so while storing', () => {
  render(<PendingBar count={3} where="production" busy onReview={() => {}} />);
  const button = screen.getByRole('button', {name: 'Storing…'}) as HTMLButtonElement;
  assert.equal(button.disabled, true);
});

test('a hidden value can be edited or removed without being shown, and an edited one only undone', () => {
  const calls: string[] = [];
  const {rerender} = render(<SecretValue lane="staging" mode="masked" onEdit={() => calls.push('edit')} onRemove={() => calls.push('remove')} />);
  fireEvent.click(screen.getByRole('button', {name: 'Edit the value in staging'}));
  fireEvent.click(screen.getByRole('button', {name: 'Remove staging'}));
  assert.deepEqual(calls, ['edit', 'remove']);
  rerender(<SecretValue lane="staging" mode="edited" value="next" onRemove={() => calls.push('remove')} onUndo={() => calls.push('undo')} />);
  assert.equal(screen.queryByRole('button', {name: 'Remove staging'}), null);
  fireEvent.click(screen.getByRole('button', {name: 'Undo the edit in staging'}));
  assert.equal(calls.at(-1), 'undo');
});
