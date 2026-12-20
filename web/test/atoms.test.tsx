import {render, screen, fireEvent} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Button, ButtonLink} from '../src/components/Button';
import {Field, Select} from '../src/components/Field';
import {Fingerprint, FingerprintSummary, HatchedFingerprint} from '../src/components/Fingerprint';
import {State} from '../src/components/State';
import {readiness} from '../src/components/states';
import {Tag} from '../src/components/Tag';

test('a button is type button by default, takes its look from the variant and can be small or wide', () => {
  render(<><Button>Cancel</Button><Button variant="primary" wide>Save</Button><Button variant="danger-solid" small type="submit">Delete Billing</Button><Button variant="ghost">Skip</Button></>);
  assert.equal(screen.getByRole('button', {name: 'Cancel'}).getAttribute('type'), 'button');
  assert.equal(screen.getByRole('button', {name: 'Cancel'}).className, 'btn');
  assert.equal(screen.getByRole('button', {name: 'Save'}).className, 'btn primary wide');
  const danger = screen.getByRole('button', {name: 'Delete Billing'});
  assert.equal(danger.className, 'btn danger solid sm');
  assert.equal(danger.getAttribute('type'), 'submit');
  assert.equal(screen.getByRole('button', {name: 'Skip'}).className, 'btn ghost');
});

test('a button reports clicks and does nothing while disabled', () => {
  let clicks = 0;
  render(<><Button onClick={() => { clicks += 1; }}>Go</Button><Button disabled onClick={() => { clicks += 10; }}>Wait</Button></>);
  fireEvent.click(screen.getByRole('button', {name: 'Go'}));
  fireEvent.click(screen.getByRole('button', {name: 'Wait'}));
  assert.equal(clicks, 1);
});

test('a button link is a real link', () => {
  render(<ButtonLink variant="primary" href="#/project/billing">Open Billing</ButtonLink>);
  const link = screen.getByRole('link', {name: 'Open Billing'});
  assert.equal(link.getAttribute('href'), '#/project/billing');
  assert.equal(link.className, 'btn primary');
});

test('a field ties its label, hint and error to the input', () => {
  render(<Field label="Email" hint="Where we send the code" error="Enter an address like name@example.test" defaultValue="x" />);
  const input = screen.getByLabelText('Email');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.match(input.className, /\berr\b/);
  const described = input.getAttribute('aria-describedby')?.split(' ') ?? [];
  assert.equal(described.length, 2);
  const text = described.map(id => document.getElementById(id)?.textContent);
  assert.deepEqual(text, ['Enter an address like name@example.test', 'Where we send the code']);
  assert.ok(document.querySelector('.hint.err .g.miss'), 'the error carries a shape as well as words');
});

test('a field without a hint or error leaves out the description and the invalid flag', () => {
  render(<Field label="Name" aside={<a href="#/x">Forgot it?</a>} />);
  const input = screen.getByLabelText(/^Name/);
  assert.equal(input.getAttribute('aria-describedby'), null);
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.ok(screen.getByRole('link', {name: 'Forgot it?'}));
});

test('a select is a labelled native select that reports the chosen value', () => {
  let chosen = '';
  render(<Select label="Role" options={[{value: 'viewer', label: 'Can view'}, {value: 'editor', label: 'Can edit'}]} defaultValue="viewer"
    onChange={event => { chosen = event.target.value; }} />);
  const select = screen.getByLabelText('Role') as HTMLSelectElement;
  assert.equal(select.tagName, 'SELECT');
  assert.equal(select.options.length, 2);
  fireEvent.change(select, {target: {value: 'editor'}});
  assert.equal(chosen, 'editor');
});

test('a tag can mark a restricted project', () => {
  render(<><Tag restricted>Restricted</Tag><Tag>3 people</Tag></>);
  assert.equal(screen.getByText('Restricted').className, 'tag restricted');
  assert.equal(screen.getByText('3 people').className, 'tag');
});

test('every state is a shape plus a word', () => {
  const words = {ok: 'Present', miss: 'Missing', diff: 'Differs', unk: 'Unknown', stored: 'Stored'} as const;
  for (const [kind, word] of Object.entries(words)) {
    const {container, unmount} = render(<State kind={kind as keyof typeof words} />);
    assert.equal(container.textContent, word);
    const shape = container.querySelector('.g.' + kind);
    assert.ok(shape, kind + ' has a shape');
    assert.equal(shape.getAttribute('aria-hidden'), 'true');
    unmount();
  }
  render(<State kind="ok">38 confirmed</State>);
  assert.ok(screen.getByText('38 confirmed'));
});

test('a fingerprint has one bar per variable, in order, is hidden from assistive technology and staggers through a custom property', () => {
  const {container} = render(<Fingerprint cells={['ok', 'miss', 'diff', 'unk', 'stored']} />);
  const strip = container.querySelector('.fp');
  assert.equal(strip?.getAttribute('aria-hidden'), 'true');
  const bars = [...container.querySelectorAll('.fp i')];
  assert.deepEqual(bars.map(bar => bar.className), ['ok', 'miss', 'diff', 'unk', 'stored']);
  assert.deepEqual(bars.map(bar => (bar as HTMLElement).style.getPropertyValue('--i')), ['0', '1', '2', '3', '4']);
});

test('the same variable lines up in every environment strip', () => {
  const development = ['ok', 'ok', 'ok'] as const;
  const production = ['ok', 'miss', 'ok'] as const;
  const {container} = render(<><Fingerprint cells={development} /><Fingerprint cells={production} mini /></>);
  const [first, second] = [...container.querySelectorAll('.fp')].map(strip => [...strip.children].map(bar => bar.className));
  assert.equal(second?.indexOf('miss'), 1);
  assert.equal(first?.length, second?.length);
  assert.ok(container.querySelector('.fp.mini'));
});

test('the text summary names the worst state', () => {
  assert.equal(readiness(['ok', 'ok']).summary, 'Ready');
  assert.equal(readiness(['ok', 'miss', 'miss', 'diff']).summary, '2 missing');
  assert.equal(readiness(['ok', 'diff']).summary, '1 differs');
  assert.equal(readiness(['diff', 'diff']).summary, '2 differ');
  assert.equal(readiness(['ok', 'unk', 'unk']).summary, '2 unknown');
  assert.equal(readiness(['ok', 'stored', 'miss']).confirmed, 2);
  assert.equal(readiness([]).summary, 'Nothing to check');
  render(<FingerprintSummary cells={['ok', 'miss']} />);
  assert.ok(screen.getByText('1 missing'));
});

test('a hatched strip is made of unknown bars', () => {
  const {container} = render(<HatchedFingerprint length={4} />);
  assert.equal(container.querySelectorAll('.fp i.unk').length, 4);
});
