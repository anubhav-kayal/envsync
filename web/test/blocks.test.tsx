import {act, fireEvent, render, screen, within} from './support';
import assert from 'node:assert/strict';
import {useState} from 'react';
import {test} from 'node:test';
import {Avatar, AvatarStack, initials} from '../src/components/Avatar';
import {Chips} from '../src/components/Chips';
import {Cmd} from '../src/components/Cmd';
import {Empty} from '../src/components/Empty';
import {EnvCard} from '../src/components/EnvCard';
import {Tabs} from '../src/components/Tabs';
import {Verdict} from '../src/components/Verdict';

test('an environment card says what is confirmed, names the worst state in words and marks a gap', () => {
  const cells = [...Array(38).fill('ok'), 'miss', 'miss', 'diff', 'unk'] as const;
  const {container} = render(<EnvCard name="production" cells={cells} sources="scan · aws-ssm inventory" reported="4 min ago" />);
  const card = screen.getByRole('article', {name: 'production'});
  assert.match(card.className, /\bbad\b/);
  assert.equal(within(card).getByText('38').tagName, 'B');
  assert.ok(within(card).getByText('of 42 confirmed · not ready'));
  assert.ok(within(card).getByText('2 missing'));
  assert.equal(container.querySelectorAll('.fp i').length, 42);
  assert.ok(within(card).getByText('scan · aws-ssm inventory'));
  assert.ok(within(card).getByText('4 min ago'));
});

test('a ready environment card is not marked as a problem', () => {
  render(<EnvCard name="development" cells={['ok', 'stored']} sources="scan" reported="now" />);
  const card = screen.getByRole('article', {name: 'development'});
  assert.doesNotMatch(card.className, /bad/);
  assert.ok(within(card).getByText('Ready'));
  assert.ok(within(card).getByText('of 2 confirmed'));
});

const tabs = [
  {id: 'evidence', label: 'Evidence', href: '#/project/billing'},
  {id: 'variables', label: 'Variables', count: 42, href: '#/project/billing/variables'},
  {id: 'access', label: 'Access', count: 3, href: '#/project/billing/access'},
];

test('tabs are links with counts, and the current one says so', () => {
  render(<Tabs label="Project" items={tabs} current="variables" />);
  const nav = screen.getByRole('navigation', {name: 'Project'});
  const links = within(nav).getAllByRole('link');
  assert.deepEqual(links.map(link => link.getAttribute('aria-current')), [null, 'page', null]);
  assert.equal(links[1]?.getAttribute('href'), '#/project/billing/variables');
  assert.equal(links[1]?.textContent, 'Variables42');
});

test('the arrow keys, Home and End move focus between tabs and wrap around', () => {
  render(<Tabs label="Project" items={tabs} current="evidence" />);
  const [first, second, third] = screen.getAllByRole('link') as HTMLAnchorElement[];
  first?.focus();
  fireEvent.keyDown(first as Element, {key: 'ArrowRight'});
  assert.equal(document.activeElement, second);
  fireEvent.keyDown(second as Element, {key: 'End'});
  assert.equal(document.activeElement, third);
  fireEvent.keyDown(third as Element, {key: 'ArrowRight'});
  assert.equal(document.activeElement, first);
  fireEvent.keyDown(first as Element, {key: 'ArrowLeft'});
  assert.equal(document.activeElement, third);
  fireEvent.keyDown(third as Element, {key: 'Home'});
  assert.equal(document.activeElement, first);
});

function ChipsHarness() {
  const [value, setValue] = useState('all');
  return <Chips label="Show" value={value} onChange={setValue} items={[
    {id: 'all', label: 'All', count: 42},
    {id: 'miss', label: 'Needs attention', count: 7, kind: 'miss'},
  ]} />;
}

test('chips press one at a time and show a shape for a state', () => {
  const {container} = render(<ChipsHarness />);
  const group = screen.getByRole('group', {name: 'Show'});
  const [all, attention] = within(group).getAllByRole('button');
  assert.equal(all?.getAttribute('aria-pressed'), 'true');
  assert.equal(attention?.getAttribute('aria-pressed'), 'false');
  assert.ok(container.querySelector('.chip .g.miss'));
  fireEvent.click(attention as Element);
  assert.equal(all?.getAttribute('aria-pressed'), 'false');
  assert.equal(attention?.getAttribute('aria-pressed'), 'true');
  assert.match(attention?.textContent ?? '', /Needs attention7/);
});

test('a verdict repeats its tone as a shape and announces itself only when it is an alert', () => {
  const {container} = render(<><Verdict>Missing in production.</Verdict><Verdict tone="ok">Ready.</Verdict>
    <Verdict alert fix="Run the scan again.">The report was rejected.</Verdict></>);
  assert.ok(container.querySelector('.verdict.miss .g.miss'));
  assert.ok(container.querySelector('.verdict.ok .g.ok'));
  const alert = screen.getByRole('alert');
  assert.match(alert.textContent ?? '', /The report was rejected\.Run the scan again\./);
  assert.equal(screen.getAllByRole('alert').length, 1);
});

test('an empty state says what is missing, what fixes it and draws a hatched strip', () => {
  const {container} = render(<Empty title="No variables yet" action={<Cmd command="envsync scan --publish refunds" />}>Publish a report from CI to fill this in.</Empty>);
  assert.ok(screen.getByText('No variables yet'));
  assert.ok(screen.getByText('Publish a report from CI to fill this in.'));
  assert.ok(container.querySelector('.empty .fp i.unk'));
  assert.ok(screen.getByText('envsync scan --publish refunds'));
});

test('Copy puts the command on the clipboard and says so', async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async (text: string) => { written.push(text); }}, configurable: true});
  render(<Cmd command="envsync scan --publish refunds" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: /Copy command/})); });
  assert.deepEqual(written, ['envsync scan --publish refunds']);
  assert.equal(screen.getByRole('button', {name: /Copy command/}).textContent, 'Copied');
  assert.equal(screen.getByRole('status').textContent, 'Command copied');
});

test('when the browser refuses to copy, Copy says so instead of pretending', async () => {
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async () => { throw new Error('denied'); }}, configurable: true});
  render(<Cmd command="envsync doctor" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: /Copy command/})); });
  assert.match(screen.getByRole('button', {name: /Copy command/}).textContent ?? '', /Copy failed/);
});

test('initials come from a name or an address', () => {
  assert.equal(initials('Ola Owner'), 'OO');
  assert.equal(initials('owner@example.test'), 'OE');
  assert.equal(initials('mira'), 'MI');
  assert.equal(initials('  '), '?');
});

test('an avatar is named, and the same name always has the same colour', () => {
  const {container} = render(<><Avatar name="Ola Owner" /><Avatar name="Ola Owner" /></>);
  const [a, b] = [...container.querySelectorAll('.avatar')];
  assert.equal(a?.className, b?.className);
  assert.match(a?.className ?? '', /\bav[1-5]\b/);
  assert.equal(screen.getAllByRole('img', {name: 'Ola Owner'}).length, 2);
});

test('an avatar stack collapses the rest into a count and still names everybody', () => {
  render(<AvatarStack people={['Ola Owner', 'Mira Member', 'Sam Support', 'Pat Peer', 'Quinn Quill']} />);
  const group = screen.getByRole('group', {name: 'Ola Owner, Mira Member, Sam Support, Pat Peer, Quinn Quill'});
  assert.equal(within(group).getAllByRole('img').length, 3);
  assert.ok(within(group).getByText('+2'));
});

test('an empty avatar stack says nobody is there', () => {
  render(<AvatarStack people={[]} />);
  assert.ok(screen.getByRole('group', {name: 'Nobody yet'}));
});
