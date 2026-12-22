import {fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {App} from '../src/App';
import {directoryServer} from '../test-support/directory';
import {problem} from '../test-support/fake';
import {Landing, checkLines, findingLines, guardLines} from '../src/routes/Landing';
import {formatSection} from '../../src/format.mjs';

type Routes = Record<string, unknown>;

function server(methods: Routes) {
  return directoryServer({
    'GET /v1/auth/methods': methods,
    'GET /v1/me': () => problem(401, 'Sign in first.', 'unauthorized'),
  });
}
const start = (hash: string) => {
  window.history.replaceState(null, '', '/app/' + hash);
  window.location.hash = hash;
};
const accounts = {password: true, oidc: false, signup: 'open'};

test('a signed-out visitor at the bare address sees the product page, with the ways in', async () => {
  start('');
  const s = server(accounts);
  render(<App fetch={(input, init) => s.fetch(input, init)} />);
  await screen.findByRole('heading', {level: 1, name: 'Ship when every environment is ready.'});
  assert.ok(screen.getAllByRole('link', {name: 'Sign in'}).every(link => link.getAttribute('href') === '#/sign-in'));
  assert.ok(screen.getAllByRole('link', {name: 'Get started'}).every(link => link.getAttribute('href') === '#/get-started'));
  assert.equal(screen.getByRole('link', {name: 'See a sample report'}).getAttribute('href'), '#/report');
  for (const name of ['How it works', 'Environments', 'Vault', 'Security']) assert.ok(screen.getByRole('button', {name}));
  assert.equal(screen.queryByLabelText('Password'), null);
});

test('an operator who turned the product page off sends the visitor straight to the sign-in', async () => {
  start('');
  const s = server({...accounts, landing: false});
  render(<App fetch={(input, init) => s.fetch(input, init)} />);
  await screen.findByRole('heading', {level: 2, name: 'Sign in'});
  assert.equal(screen.queryByRole('heading', {name: 'Ship when every environment is ready.'}), null);
});

test('Get started opens account creation, and the sign-in page leads back to the product page', async () => {
  start('#/get-started');
  const s = server(accounts);
  render(<App fetch={(input, init) => s.fetch(input, init)} />);
  await screen.findByRole('heading', {level: 2, name: 'Create your account'});
  assert.equal(screen.getByRole('link', {name: 'EnvSync home'}).getAttribute('href'), '#/');
});

test('the page names a server without open sign-up honestly: it offers account creation, not a free start', () => {
  render(<Landing signupOpen={false} />);
  assert.equal(screen.queryByRole('link', {name: 'Get started'}), null);
  assert.ok(screen.getAllByRole('link', {name: 'Create an account'}).length >= 2);
});

test('the hero check blocks the deploy, and passes once the two variables are added', async () => {
  render(<Landing signupOpen />);
  const status = screen.getByRole('status');
  assert.match(status.textContent ?? '', /Guard blocked the deploy/);
  assert.match(status.textContent ?? '', /PAYMENT_API_KEY and STRIPE_WEBHOOK_SECRET/);
  assert.equal(within(status).queryAllByRole('button').length, 0, 'the button is not part of what is announced');
  assert.ok(screen.getByText('2 missing'));
  const button = screen.getByRole('button', {name: 'Add the two variables and check again'});
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  fireEvent.click(button);
  await waitFor(() => assert.match(screen.getByRole('status').textContent ?? '', /Guard passed/));
  assert.equal(screen.queryByText('2 missing'), null);
  assert.equal(screen.getByRole('button', {name: 'Show the blocked deploy again'}).getAttribute('aria-pressed'), 'true');
});

test('the menu moves to a section without changing the address, which holds the dashboard routes', () => {
  start('');
  render(<Landing signupOpen />);
  const before = window.location.hash;
  fireEvent.click(screen.getByRole('button', {name: 'Security'}));
  assert.equal(window.location.hash, before);
  assert.equal(document.activeElement?.id, 'security');
});

test('links that leave the page open the project source safely, and the security limits are stated beside the promises', () => {
  render(<Landing signupOpen />);
  for (const link of document.querySelectorAll('a[target="_blank"]')) assert.equal(link.getAttribute('rel'), 'noreferrer');
  assert.ok(screen.getByText('A fully compromised server can read the values it stores'));
  assert.ok(screen.getByText('A lost key file loses the values it sealed, with no recovery'));
});

test('the terminals on the product page show what the CLI prints for the same findings, so the copy cannot drift', () => {
  const at = (file: string, line: number, column: number) => ({file, line, column});
  const text = (lines: {text: string}[]) => lines.map(line => line.text);
  assert.deepEqual(text(checkLines), formatSection('checks', [
    {key: 'DATABASE_URL', target: 'app/development', status: 'present', evidence: [at('src/db.js', 1, 13)]},
    {key: 'STRIPE_KEY', target: 'app/development', status: 'absent', evidence: [at('src/db.js', 2, 8)]},
  ]));
  assert.deepEqual(text(findingLines), formatSection('findings', [{rule: 'missing-required', key: 'STRIPE_KEY', target: 'app/development', evidence: [at('src/db.js', 2, 8)]}]));
  assert.deepEqual(text(guardLines), formatSection('findings', [{rule: 'missing-required', key: 'PAYMENT_WEBHOOK_SECRET', target: 'billing/production', evidence: [at('index.js', 2, 11)]}]));
});

test('a signed-out visitor who opened a deep link and then goes to the bare address sees the product page, not the sign-in again', async () => {
  start('#/projects/abc');
  const s = server(accounts);
  render(<App fetch={(input, init) => s.fetch(input, init)} />);
  await screen.findByRole('heading', {name: /sign in/i});
  fireEvent.click(screen.getAllByRole('link', {name: 'EnvSync home'})[0]!);
  await screen.findByRole('heading', {level: 1, name: 'Ship when every environment is ready.'});
});

test('the matrix preview, which scrolls sideways on a narrow screen, is a labelled region a keyboard can reach', () => {
  render(<Landing signupOpen />);
  const region = screen.getByRole('region', {name: /Example project matrix/});
  assert.equal(region.getAttribute('tabindex'), '0');
});
