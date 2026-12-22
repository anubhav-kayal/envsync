import {render, screen} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {People} from '../src/routes/People';
import {ReauthProvider} from '../src/routes/Reauth';
import {Shell} from '../src/components/Shell';
import {ann, fakeServer, withServices} from '../test-support/fake';
import {peopleServer} from '../test-support/people';

/** Headings never skip a level on the way down, so a screen reader's heading list reads as an outline. */
function headingsDescendInOrder(where: string) {
  const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(heading => Number(heading.tagName[1]));
  assert.ok(levels.length > 1, where + ' has headings');
  levels.forEach((level, index) => assert.ok(index === 0 || level <= (levels[index - 1] ?? 0) + 1, where + ': h' + level + ' follows h' + levels[index - 1] + ' in ' + levels.join(',')));
}

/** The rule screen readers and voice control rely on: a control with its own label still has its visible words in that label. */
function everyNameHoldsItsWords(where: string) {
  const labelled = [...document.querySelectorAll<HTMLElement>('button[aria-label], a[aria-label]')];
  assert.ok(labelled.length > 0, where + ' has labelled controls to check');
  for (const control of labelled) {
    const copy = control.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[role="img"]').forEach(image => image.remove());
    const words = (copy.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!words) continue;
    assert.ok((control.getAttribute('aria-label') ?? '').toLowerCase().includes(words), where + ': "' + control.getAttribute('aria-label') + '" does not hold its visible text "' + words + '"');
  }
}

test('on People, a labelled control says its visible words in its name', async () => {
  render(withServices(<ToastProvider><ReauthProvider hasPassword><People address="acme" /></ReauthProvider></ToastProvider>, {fetch: peopleServer().fetch}));
  await screen.findByText('Bea Admin');
  everyNameHoldsItsWords('People');
  headingsDescendInOrder('People');
});

test('on the account page, a labelled control says its visible words in its name', async () => {
  const here = {id: 'a'.repeat(64), current: true, label: 'Test browser', address: '192.0.2.1', createdAt: '2026-12-10T08:00:00Z', seenAt: '2026-12-15T09:30:00Z'};
  const other = {...here, id: 'b'.repeat(64), current: false};
  const server = fakeServer({'GET /v1/me': ann, 'GET /v1/me/sessions': {items: [here, other]}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []}});
  render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: server.fetch, methods: {password: true, oidc: false, signup: 'invite'}}));
  await screen.findByRole('heading', {level: 2, name: 'You'});
  everyNameHoldsItsWords('Account');
  headingsDescendInOrder('Account');
});

test('in the top bar, the link to the account says the person\'s name first', () => {
  render(<Shell crumbs={[{label: 'Directory'}]} user="Ola Owner" accountHref="#/account" onFind={() => {}} findHref="#/find"><h1>Page</h1></Shell>);
  everyNameHoldsItsWords('the top bar');
});
