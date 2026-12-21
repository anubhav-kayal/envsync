import {act, fireEvent, render, renderHook, screen, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Shell} from '../src/components/Shell';
import {ThemeControl, applyTheme, savedTheme} from '../src/components/ThemeControl';
import {hrefFor, matchRoute, parseHash, useRoute} from '../src/router';

test('a fragment address keeps today\'s shape and decodes each segment', () => {
  const route = parseHash('#/project/billing/variables/DATABASE_URL?q=db%20url');
  assert.deepEqual(route.segments, ['project', 'billing', 'variables', 'DATABASE_URL']);
  assert.equal(route.query.get('q'), 'db url');
  assert.deepEqual(parseHash('#/join/join-abcd1234').segments, ['join', 'join-abcd1234']);
  assert.deepEqual(parseHash('').segments, []);
  assert.deepEqual(parseHash('#/').segments, []);
  assert.deepEqual(parseHash('#/a/%E0%A4%A').segments, ['a', '%E0%A4%A'], 'a broken escape is kept as written');
});

test('an address built from segments cannot be changed by what is in them', () => {
  assert.equal(hrefFor('project', 'billing', 'variables'), '#/project/billing/variables');
  assert.equal(hrefFor('project', 'a/b?c#d'), '#/project/a%2Fb%3Fc%23d');
  assert.deepEqual(parseHash(hrefFor('project', 'a/b?c#d')).segments, ['project', 'a/b?c#d']);
});

test('a route pattern captures named segments and only matches whole addresses', () => {
  assert.deepEqual(matchRoute(['project', 'billing', 'variables', 'KEY'], 'project', ':name', 'variables', ':key'), {name: 'billing', key: 'KEY'});
  assert.equal(matchRoute(['project', 'billing'], 'project', ':name', 'variables'), null);
  assert.equal(matchRoute(['project', 'billing', 'x'], 'project', ':name'), null);
  assert.equal(matchRoute(['team', 'billing'], 'project', ':name'), null);
  assert.deepEqual(matchRoute([], ), {});
});

test('the route hook follows the address bar', async () => {
  window.location.hash = '#/project/billing';
  const {result} = renderHook(() => useRoute());
  assert.deepEqual(result.current.segments, ['project', 'billing']);
  await act(async () => {
    window.location.hash = '#/join/join-abcd1234';
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  assert.deepEqual(result.current.segments, ['join', 'join-abcd1234']);
});

test('the theme follows the device until a choice is made, and a bad saved value is ignored', () => {
  assert.equal(savedTheme(), 'system');
  localStorage.setItem('envsync-theme', 'purple');
  assert.equal(savedTheme(), 'system');
  localStorage.setItem('envsync-theme', 'dark');
  assert.equal(savedTheme(), 'dark');
  applyTheme('dark');
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');
  applyTheme('system');
  assert.equal(document.documentElement.hasAttribute('data-theme'), false);
});

test('the theme control lists three choices, applies and remembers one, and returns focus to its button', () => {
  render(<ThemeControl />);
  const button = screen.getByRole('button', {name: 'Theme: Match my device'});
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  fireEvent.click(button);
  const menu = screen.getByRole('menu', {name: 'Theme'});
  assert.deepEqual(within(menu).getAllByRole('menuitemradio').map(item => item.textContent?.replace('✓', '')), ['Match my device', 'Light', 'Dark']);
  assert.equal(within(menu).getByRole('menuitemradio', {name: /Match my device/}).getAttribute('aria-checked'), 'true');
  fireEvent.click(within(menu).getByRole('menuitemradio', {name: 'Dark'}));
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(localStorage.getItem('envsync-theme'), 'dark');
  assert.equal(screen.queryByRole('menu'), null);
  assert.equal(document.activeElement, screen.getByRole('button', {name: 'Theme: Dark'}));
});

test('a saved theme is applied when the control appears, and Escape closes the menu', () => {
  localStorage.setItem('envsync-theme', 'light');
  render(<ThemeControl />);
  assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
  fireEvent.click(screen.getByRole('button', {name: 'Theme: Light'}));
  fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'});
  assert.equal(screen.queryByRole('menu'), null);
});

test('when storage is blocked the choice still applies to this page', () => {
  const blocked = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {get() { throw new Error('blocked'); }, configurable: true});
  try {
    assert.equal(savedTheme(), 'system');
    render(<ThemeControl />);
    fireEvent.click(screen.getByRole('button', {name: /Theme/}));
    fireEvent.click(screen.getByRole('menuitemradio', {name: 'Light'}));
    assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
  } finally {
    if (blocked) Object.defineProperty(globalThis, 'localStorage', blocked);
  }
});

function shell(onFind: (query: string) => void = () => {}) {
  return render(
    <Shell crumbs={[{label: 'Acme Synthetic', href: '#/'}, {label: 'Payments', href: '#/workspace/payments'}, {label: 'Billing'}]}
      user="Ola Owner" onFind={onFind} findHref="#/find"><h1>Billing</h1></Shell>,
  );
}

test('the shell has a skip link, a top bar, breadcrumbs that end on the current page, and the page', () => {
  shell();
  assert.ok(screen.getByRole('link', {name: 'Skip to content'}));
  assert.ok(screen.getByRole('banner'));
  const crumbs = screen.getByRole('navigation', {name: 'Location'});
  assert.equal(within(crumbs).getByText('Billing').getAttribute('aria-current'), 'page');
  assert.equal(within(crumbs).getByRole('link', {name: 'Payments'}).getAttribute('href'), '#/workspace/payments');
  assert.equal(screen.getByRole('main').id, 'main');
  assert.ok(screen.getByRole('link', {name: 'EnvSync home'}));
  assert.ok(screen.getAllByRole('img', {name: 'Ola Owner'}).length);
});

test('on a phone only the current breadcrumb is kept', () => {
  const {container} = shell();
  const hidden = [...container.querySelectorAll('.crumbs .crumb.hide-sm')].map(item => item.textContent?.replace('/', ''));
  assert.deepEqual(hidden, ['Acme Synthetic', 'Payments']);
});

test('the skip link moves focus to the page', () => {
  shell();
  fireEvent.click(screen.getByRole('link', {name: 'Skip to content'}));
  assert.equal(document.activeElement, screen.getByRole('main'));
});

test('pressing / focuses Find, but not while typing in a field', () => {
  shell();
  const find = screen.getByRole('searchbox', {name: 'Find a variable in any project'});
  fireEvent.keyDown(document.body, {key: '/'});
  assert.equal(document.activeElement, find);
  (document.activeElement as HTMLElement).blur();
  const other = document.createElement('input');
  document.body.append(other);
  other.focus();
  assert.equal(fireEvent.keyDown(other, {key: '/'}), true);
  assert.equal(document.activeElement, other);
  other.remove();
});

test('pressing / does nothing while a sheet is open or with a modifier key held', () => {
  shell();
  const find = screen.getByRole('searchbox');
  document.body.classList.add('sheet-open');
  fireEvent.keyDown(document.body, {key: '/'});
  assert.notEqual(document.activeElement, find);
  document.body.classList.remove('sheet-open');
  fireEvent.keyDown(document.body, {key: '/', ctrlKey: true});
  assert.notEqual(document.activeElement, find);
});

test('Find sends what was typed, and an empty search does nothing', () => {
  const found: string[] = [];
  shell(query => found.push(query));
  const find = screen.getByRole('searchbox');
  fireEvent.submit(find.closest('form') as Element);
  fireEvent.change(find, {target: {value: '  DATABASE_URL '}});
  fireEvent.submit(find.closest('form') as Element);
  assert.deepEqual(found, ['DATABASE_URL']);
});

test('on a phone Find is an icon that links to the find screen', () => {
  shell();
  const icon = screen.getByRole('link', {name: 'Find a variable in any project'});
  assert.equal(icon.getAttribute('href'), '#/find');
  assert.match(icon.className, /find-icon/);
});

test('with no saved choice the dark tokens follow the device through a media query', async () => {
  const {readFile} = await import('node:fs/promises');
  const css = await readFile('web/src/styles/tokens.css', 'utf8');
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\)/);
});

test('the current breadcrumb can offer a menu of its neighbours, which closes on Escape and gives focus back', () => {
  render(<Shell crumbs={[{label: 'Acme Synthetic', href: '#/'}, {label: 'Billing', menu: {title: 'Projects in Payments', items: [
    {label: 'Billing', href: '#/project/billing', current: true}, {label: 'Refunds', href: '#/project/refunds'}]}}]} user="Ola Owner"><h1>Billing</h1></Shell>);
  const nav = screen.getByRole('navigation', {name: 'Location'});
  assert.equal(within(nav).getByText('Billing').getAttribute('aria-current'), 'page');
  const button = within(nav).getByRole('button', {name: 'Projects in Payments'});
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  fireEvent.click(button);
  const list = within(nav).getByRole('list', {name: 'Projects in Payments'});
  assert.equal(within(list).getByRole('link', {name: /Refunds/}).getAttribute('href'), '#/project/refunds');
  assert.equal(within(list).getByRole('link', {name: /Billing/}).getAttribute('aria-current'), 'page');
  fireEvent.keyDown(list, {key: 'Escape'});
  assert.equal(within(nav).queryByRole('list'), null);
  assert.equal(document.activeElement, button);
  fireEvent.click(button);
  fireEvent.pointerDown(document.body);
  assert.equal(within(nav).queryByRole('list'), null);
});
