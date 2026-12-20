import {fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ConfirmSheet} from '../src/components/ConfirmSheet';
import {Feed} from '../src/components/Feed';
import {KeyOnce} from '../src/components/KeyOnce';
import {PersonRow} from '../src/components/PersonRow';

test('a feed entry shows the exact time, who did it, the action in code and what it was about', () => {
  render(<Feed label="Recent" entries={[{id: '1', time: '2026-12-18T09:30:00Z', who: 'Ola Owner', action: 'member.removed', note: 'Acme · organization'}]} />);
  const item = screen.getByRole('list', {name: 'Recent'}).children[0];
  assert.match(item?.textContent ?? '', /12-18 09:30.*Ola Owner.*member\.removed.*Acme · organization/);
  assert.equal(item?.querySelector('time')?.getAttribute('datetime'), '2026-12-18T09:30:00Z');
});

test('a person row names the person, shows the address under a name, and falls back to the address or a plain word', () => {
  render(<ul><PersonRow name="Ola Owner" email="owner@example.test"><span>Owner</span></PersonRow><PersonRow name={null} email="x@example.test" /><PersonRow name={null} email={null} /></ul>);
  assert.ok(screen.getByText('owner@example.test'));
  assert.ok(screen.getByText('x@example.test'));
  assert.ok(screen.getByText('Unnamed person'));
});

test('a key shown once says it is not shown again and can be selected', () => {
  let done = 0;
  render(<KeyOnce label="Invitation link" value="https://example.test/#/join/join-aaaa-bbbb-cccc-dddd" onDone={() => done++} />);
  assert.match(document.body.textContent ?? '', /Copy it now: it is not shown again/);
  const field = screen.getByRole('textbox', {name: 'Invitation link'}) as HTMLInputElement;
  assert.equal(field.readOnly, true);
  assert.match(field.value, /join-aaaa/);
  fireEvent.click(screen.getByRole('button', {name: 'I have copied it'}));
  assert.equal(done, 1);
});

test('deleting by typing the name sends nothing until the name matches, and the red button names the thing', async () => {
  let ran = 0;
  let finished = 0;
  render(<ConfirmSheet open name="Billing" consequence="Its reports go with it." run={async () => { ran++; }} onClose={() => {}} onDone={() => finished++} />);
  const button = screen.getByRole('button', {name: 'Delete Billing'});
  assert.match(button.className, /danger/);
  fireEvent.change(screen.getByLabelText('Type Billing to confirm'), {target: {value: 'billing'}});
  fireEvent.click(button);
  await screen.findByText(/Type the name exactly/);
  assert.equal(ran, 0);
  fireEvent.change(screen.getByLabelText('Type Billing to confirm'), {target: {value: 'Billing'}});
  fireEvent.click(screen.getByRole('button', {name: 'Delete Billing'}));
  await waitFor(() => assert.equal(finished, 1));
  assert.equal(ran, 1);
});
