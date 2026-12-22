import {cleanup, fireEvent, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {App} from '../src/App';
import {directoryServer} from '../test-support/directory';
import {ann, problem} from '../test-support/fake';
import type {Seen} from '../test-support/fake';

type Routes = Record<string, unknown>;

/** A server whose sign-in state can change: `state.person` is what /v1/me answers. */
function server(state: {person: typeof ann | null}, routes: Routes = {}, methods: Routes = {password: true, oidc: false, signup: 'invite'}) {
  const base = directoryServer({
    'GET /v1/auth/methods': methods,
    'GET /v1/me': () => state.person ?? problem(401, 'Sign in first.', 'unauthorized'),
    'GET /v1/me/sessions': {items: []},
    'GET /v1/me/projects': {items: []},
    'POST /auth/password': () => { state.person = ann; return {}; },
    ...routes,
  });
  return base;
}
const start = (hash: string, search = '') => {
  window.history.replaceState(null, '', '/app/' + search + hash);
  window.location.hash = hash;
};
const fetcher = (s: ReturnType<typeof server>) => (input: string, init?: RequestInit) => s.fetch(input, init);

test('without accounts the page is the sample report alone, asks only which methods exist, and keeps the theme control', async () => {
  start('');
  const s = server({person: null}, {}, {oidc: false});
  render(<App fetch={fetcher(s)} />);
  await screen.findByRole('heading', {level: 1, name: 'Configuration review'});
  assert.deepEqual(s.paths(), ['GET /v1/auth/methods']);
  assert.equal(document.querySelector('.scope')?.textContent, 'Sample project / Billing');
  assert.equal(screen.queryByRole('heading', {name: 'Sign in'}), null);
  assert.ok(screen.getByRole('button', {name: /^Theme:/}));
  assert.equal(screen.queryByRole('button', {name: 'Sign out'}), null);
  // Today's mode has no find across projects, so the top bar does not offer one.
  assert.equal(screen.queryByRole('searchbox'), null);
  assert.equal(screen.queryByRole('link', {name: 'Find a variable in any project'}), null);
});

test('a provider without accounts does not ask who is signed in', async () => {
  start('');
  const s = server({person: null}, {'GET /v1/me/projects': {items: []}}, {oidc: true});
  render(<App fetch={fetcher(s)} />);
  await screen.findByRole('link', {name: 'Sign in with SSO'});
  await waitFor(() => assert.ok(s.paths().includes('GET /v1/me/projects')));
  assert.equal(s.paths().includes('GET /v1/me'), false);
});

test('a signed-out visitor with accounts sees the showcase and the sign-in form', async () => {
  start('#/sign-in');
  const s = server({person: null});
  render(<App fetch={fetcher(s)} />);
  await screen.findByRole('heading', {level: 2, name: 'Sign in'});
  assert.ok(screen.getByRole('heading', {level: 1, name: /Know every environment is ready/}));
  assert.deepEqual(s.paths(), ['GET /v1/auth/methods', 'GET /v1/me']);
});

test('signing in shows the directory, with the person and a sign-out form in the top bar', async () => {
  start('#/sign-in');
  const s = server({person: null});
  render(<App fetch={fetcher(s)} />);
  fireEvent.change(await screen.findByLabelText('Email address'), {target: {value: 'ann@example.test'}});
  fireEvent.change(screen.getByLabelText('Password'), {target: {value: 'correct horse battery'}});
  fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
  await screen.findByText(/you are an owner/);
  assert.equal(screen.getByRole('link', {name: /^Ann Example ?, your account$/}).getAttribute('href'), '#/account');
  const out = screen.getByRole('button', {name: 'Sign out'});
  assert.equal(out.closest('form')?.getAttribute('action'), '/auth/logout');
  assert.equal(out.closest('form')?.getAttribute('method'), 'post');
  assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Acme Sample/);
});

test('a page a signed-out visitor asked for is returned to after signing in, and only a plain route of this app', async () => {
  start('#/project/billing');
  const s = server({person: null}, {
    'GET /v1/projects/billing/scans': {items: [{id: 's9', revision: 'abcdef1234567890', receivedAt: '2026-12-01T00:00:00Z'}]},
    'GET /v1/projects/billing/audit-events': {items: []},
    'GET /v1/projects/billing/scans/s9': {checks: [], findings: []},
  });
  render(<App fetch={fetcher(s)} />);
  fireEvent.change(await screen.findByLabelText('Email address'), {target: {value: 'ann@example.test'}});
  fireEvent.change(screen.getByLabelText('Password'), {target: {value: 'correct horse battery'}});
  fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
  await screen.findByText('Connected project / billing');
  assert.equal(window.location.hash, '#/project/billing');
});

test('a provider refusal in the address is explained once and the query is removed', async () => {
  start('', '?sign-in=invite_only');
  render(<App fetch={fetcher(server({person: null}))} />);
  assert.match((await screen.findByRole('alert')).textContent ?? '', /only accepts invited people/);
  assert.equal(window.location.search, '');
});

test('a provider sign-in that waits for its second step opens on it, then lands signed in with a note about recovery codes', async () => {
  start('', '?second-step=1');
  const state = {person: null as typeof ann | null};
  const s = server(state, {'POST /auth/second': () => { state.person = ann; return {ok: true, recovery: {left: 1, low: true}}; }});
  render(<App fetch={fetcher(s)} />);
  await screen.findByRole('heading', {level: 2, name: 'Check it is you'});
  assert.equal(window.location.search, '');
  fireEvent.click(screen.getByRole('button', {name: /use a recovery code/}));
  fireEvent.change(screen.getByLabelText('Recovery code'), {target: {value: 'abcd-1234'}});
  fireEvent.click(screen.getByRole('button', {name: 'Use recovery code'}));
  assert.match((await screen.findByText(/1 recovery code is left/)).textContent ?? '', /signed in with a recovery code/);
});

test('an invitation address shows the offer to a signed-out visitor and keeps the invitation for the sign-in', async () => {
  const code = 'join-abcd-efgh-ijkl-mnop';
  start('#/join/' + code);
  const s = server({person: null}, {'POST /v1/invitations/preview': {organization: 'Acme Sample', role: 'member', expiresAt: '2026-12-25T10:00:00Z'}});
  render(<App fetch={fetcher(s)} />);
  await screen.findByText(/You are invited to join/);
  assert.ok(screen.getByRole('button', {name: 'Create an account with this invitation'}));
});

test('a signed-in person on an invitation page joins and lands in the organization with a notice', async () => {
  const code = 'join-abcd-efgh-ijkl-mnop';
  start('#/join/' + code);
  const s = server({person: ann}, {
    'POST /v1/invitations/preview': {organization: 'Acme Sample', role: 'member', expiresAt: '2026-12-25T10:00:00Z'},
    'POST /v1/invitations/accept': {organization: {address: 'acme', name: 'Acme Sample'}, joined: true},
  });
  render(<App fetch={fetcher(s)} />);
  fireEvent.click(await screen.findByRole('button', {name: 'Join Acme Sample'}));
  await waitFor(() => assert.equal(window.location.hash, '#/org/acme'));
  await screen.findByText(/you are an owner/);
  assert.match(document.querySelector('.toasts')?.textContent ?? '', /You joined the organization Acme Sample\./);
});

test('a provider sign-in that joined an organization is told once and opens it', async () => {
  start('', '?joined=acme');
  render(<App fetch={fetcher(server({person: ann}))} />);
  await waitFor(() => assert.equal(window.location.hash, '#/org/acme'));
  await screen.findByText(/you are an owner/);
  assert.match(document.querySelector('.toasts')?.textContent ?? '', /You joined the organization acme\./);
  assert.equal(window.location.search, '');
});

test('the account opens from its address, and a link result sends a signed-in person there', async () => {
  start('#/account');
  render(<App fetch={fetcher(server({person: ann}))} />);
  await screen.findByRole('heading', {level: 1, name: 'Your account'});
  assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Your account/);
});

test('a signed-out visitor can still open the sample report from its address', async () => {
  start('#/report');
  render(<App fetch={fetcher(server({person: null}))} />);
  await screen.findByRole('heading', {level: 1, name: 'Configuration review'});
});

test('Find opens from its address and searches the name in it, and an unknown address says nothing lives there', async () => {
  start('#/find?q=DATABASE');
  const s = server({person: ann}, {'GET /v1/find?q=DATABASE': {items: [], truncated: false}});
  render(<App fetch={fetcher(s)} />);
  assert.ok(await screen.findByText('No project has a name like DATABASE'));
  assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Find a variable/);
  cleanup();
  cleanup();
  start('#/nowhere/at/all');
  render(<App fetch={fetcher(server({person: ann}))} />);
  assert.ok(await screen.findByText('Nothing lives at this address'));
});

test('a failing sign-in check is reported, not mistaken for being signed out', async () => {
  start('');
  const s = server({person: null}, {'GET /v1/me': problem(500, 'The server could not complete this request.')});
  render(<App fetch={fetcher(s)} />);
  assert.match((await screen.findByRole('alert')).textContent ?? '', /could not check whether you are signed in/);
});

test('every request the app makes is to the same origin', async () => {
  start('');
  const s = server({person: ann});
  render(<App fetch={fetcher(s)} />);
  await screen.findByText(/you are an owner/);
  const seen: Seen[] = s.seen;
  assert.ok(seen.every(item => item.path.startsWith('/')), 'no absolute address was requested');
});

test('the sign-in is checked once, not again on every render', async () => {
  start('#/sign-in');
  const s = server({person: null});
  render(<App fetch={fetcher(s)} />);
  await screen.findByRole('heading', {level: 2, name: 'Sign in'});
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(s.paths().filter(path => path === 'GET /v1/me').length, 1);
});

test('opening an address inside an organization names the organization in the breadcrumb, not only the directory', async () => {
  start('#/org/acme/people');
  render(<App fetch={fetcher(server({person: ann}))} />);
  await waitFor(() => assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Acme Sample/));
});

test('a project\'s breadcrumb names the organization that owns it and its workspace, with a menu of the workspace\'s projects', async () => {
  start('#/project/refunds');
  const s = server({person: ann}, {
    'GET /v1/organizations': {items: [{id: 'o1', address: 'acme', name: 'Acme Sample', role: 'owner'}, {id: 'o2', address: 'other', name: 'Other Synthetic', role: 'owner'}]},
    'GET /v1/projects/refunds': {id: 'refunds', name: 'Refunds', description: '', restricted: false, organizationId: 'o2', workspaceId: 'w9', role: 'owner'},
    'GET /v1/projects/refunds/scans': {items: []}, 'GET /v1/projects/refunds/variables': {scan: null, environments: [], olderCli: false, total: 0, items: []},
    'GET /v1/organizations/o2/workspaces': {items: [{id: 'w9', name: 'Money', description: '', role: 'owner'}]},
    'GET /v1/workspaces/w9/projects': {items: [{id: 'refunds', name: 'Refunds'}, {id: 'payouts', name: 'Payouts'}]},
  });
  render(<App fetch={fetcher(s)} />);
  await waitFor(() => assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Other Synthetic\s*\/\s*Money\s*\/\s*Refunds/));
  assert.equal(screen.getByRole('link', {name: 'Other Synthetic'}).getAttribute('href'), '#/org/other');
  fireEvent.click(screen.getByRole('button', {name: 'Projects in Money'}));
  assert.equal(screen.getByRole('link', {name: 'Payouts'}).getAttribute('href'), '#/project/payouts');
});

test('a project whose workspace cannot be read still names its organization and itself', async () => {
  start('#/project/refunds');
  const s = server({person: ann}, {
    'GET /v1/projects/refunds': {id: 'refunds', name: 'Refunds', description: '', restricted: false, organizationId: 'o1', workspaceId: 'w9', role: 'owner'},
    'GET /v1/projects/refunds/scans': {items: []}, 'GET /v1/projects/refunds/variables': {scan: null, environments: [], olderCli: false, total: 0, items: []},
  });
  render(<App fetch={fetcher(s)} />);
  await waitFor(() => assert.match(document.querySelector('.crumbs')?.textContent ?? '', /Acme Sample\s*\/\s*Refunds/));
  assert.equal(screen.queryByRole('button', {name: /Projects in/}), null);
});

test('an address with characters outside a plain route is not returned to, and no provider link carries it', async () => {
  start('#/project/a b');
  const s = server({person: null}, {}, {password: true, oidc: true, signup: 'invite'});
  render(<App fetch={fetcher(s)} />);
  const link = await screen.findByRole('link', {name: 'Sign in with your provider'});
  assert.equal(link.getAttribute('href'), '/auth/login');
  fireEvent.change(screen.getByLabelText('Email address'), {target: {value: 'ann@example.test'}});
  fireEvent.change(screen.getByLabelText('Password'), {target: {value: 'correct horse battery'}});
  fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
  await screen.findByText(/you are an owner/);
  assert.equal(window.location.hash, '#/');
});

test('a handoff link opened signed out is never remembered, so its key reaches no provider link or request', async () => {
  const key = 'K'.repeat(43);
  start('#/handoff/hand-' + 'T'.repeat(22) + '/' + key);
  const s = server({person: null}, {'POST /v1/handoffs/status': {state: 'ready', expiresAt: '2026-12-25T10:00:00Z', singleOpen: false}, 'POST /auth/oidc/start': {}}, {password: true, oidc: true, signup: 'invite'});
  render(<App fetch={fetcher(s)} />);
  await screen.findByText(/Someone shared a text with you/);
  window.location.hash = '#/sign-in';
  const button = await screen.findByRole('button', {name: 'Sign in with your provider'}).catch(() => null);
  const link = button ? null : await screen.findByRole('link', {name: 'Sign in with your provider'});
  assert.equal(link?.getAttribute('href') ?? '/auth/login', '/auth/login');
  if (button) {
    fireEvent.click(button);
    await waitFor(() => assert.ok(s.seen.some(item => item.path === '/auth/oidc/start')));
  }
  const text = JSON.stringify(s.seen.filter(item => item.path !== '/v1/handoffs/status'));
  assert.equal(text.includes(key), false);
  assert.equal(document.body.innerHTML.includes(key), false);
});

const invited = {'POST /v1/invitations/preview': {organization: 'Acme Sample', role: 'member', expiresAt: '2026-12-25T10:00:00Z'}};

test('signing in with a password on an invitation page returns to the invitation, where it can be accepted', async () => {
  const code = 'join-abcdefgh1234';
  start('#/join/' + code);
  const s = server({person: null}, invited);
  render(<App fetch={fetcher(s)} />);
  fireEvent.change(await screen.findByLabelText('Email address'), {target: {value: 'ann@example.test'}});
  fireEvent.change(screen.getByLabelText('Password'), {target: {value: 'correct horse battery'}});
  fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
  await screen.findByRole('button', {name: 'Join Acme Sample'});
  assert.equal(window.location.hash, '#/join/' + code);
});

test('after leaving the invitation page for the sign-in page, the provider sign-in still starts on the server with the code', async () => {
  const code = 'join-abcdefgh1234';
  start('#/join/' + code);
  const s = server({person: null}, {...invited, 'POST /auth/oidc/start': {}}, {password: true, oidc: true, signup: 'invite'});
  render(<App fetch={fetcher(s)} />);
  await screen.findByText(/You are invited to join/);
  window.location.hash = '#/sign-in';
  await waitFor(() => assert.ok(!screen.queryByText(/You are invited to join/), 'offer still shown; hash ' + window.location.hash));
    const button = await screen.findByRole('button', {name: 'Sign in with your provider'});
  assert.equal(screen.queryByRole('link', {name: 'Sign in with your provider'}), null);
  fireEvent.click(button);
  await waitFor(() => assert.ok(s.seen.some(item => item.path === '/auth/oidc/start')));
  const body = s.seen.find(item => item.path === '/auth/oidc/start')?.body;
  assert.deepEqual(body, {invitation: code, returnTo: '#/join/' + code});
});
