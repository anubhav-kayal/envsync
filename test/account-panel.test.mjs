import assert from 'node:assert/strict';
import test from 'node:test';
import {fakeServer, flush, launch, problem} from '../test-support/dom-stub.mjs';
import {applyTheme, chooseTheme, savedTheme} from '../src/server/web/theme.js';

const accounts = (extra = {}) => ({oidc: true, password: true, signup: 'invite', ...extra});
const ann = (extra = {}) => ({
  id: 'u1', name: 'Ann Example', email: 'ann@example.test', emailVerified: true, signInEmail: 'ann@example.test', hasPassword: true,
  identities: [], ...extra,
});
const sessions = (extra = []) => ({items: [
  {id: 'a'.repeat(64), current: true, label: 'Test browser', address: '192.0.2.1', createdAt: '2026-12-10T08:00:00Z', seenAt: '2026-12-15T09:30:00Z'}, ...extra]});
const other = {id: 'b'.repeat(64), current: false, label: 'Other browser', address: '192.0.2.2', createdAt: '2026-12-09T08:00:00Z', seenAt: '2026-12-14T10:00:00Z'};

/** A signed-in server whose account is whatever `state.account` holds. */
function signedIn(state, routes = {}) {
  return fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': () => state.account,
    'GET /v1/me/sessions': () => state.sessions ?? sessions(),
    'GET /v1/me/projects': {items: []},
    ...routes,
  });
}
const open = async (server, options = {}) => {
  const page = await launch(server.request, {hash: '#/account', ...options});
  await flush();
  return page;
};
const forms = get => get('account').all(node => node.tagName === 'form');
const formWith = (get, name) => forms(get).find(form => form.find(node => node.name === name));
async function submit(form, values = {}) {
  for (const [name, value] of Object.entries(values)) form.field(name).value = value;
  form.trigger('submit');
  await flush();
}

test('the theme choice is one of three, saved, and applied to the page', () => {
  const saved = new Map();
  const storage = {read: key => saved.get(key) ?? null, write: (key, value) => saved.set(key, value)};
  const document = {documentElement: {value: null, setAttribute(name, value) { this.value = value; }, removeAttribute() { this.value = null; }}};
  assert.equal(savedTheme(storage), 'system');
  saved.set('envsync-theme', 'neon');
  assert.equal(savedTheme(storage), 'system', 'an unknown value is ignored');
  chooseTheme({document, storage}, 'dark');
  assert.equal(document.documentElement.value, 'dark');
  assert.equal(savedTheme(storage), 'dark');
  applyTheme(document, 'system');
  assert.equal(document.documentElement.value, null);
  assert.equal(savedTheme(undefined), 'system');
});

test('the account panel shows the person, their sign-in methods, sessions and theme in one panel', async () => {
  const state = {account: ann({identities: [{id: 'f'.repeat(16), issuer: 'https://login.example.test', createdAt: '2026-12-11T10:15:00Z'}]}), sessions: sessions([other])};
  const {get} = await open(signedIn(state));
  assert.equal(get('account').hidden, false);
  assert.equal(get('reports').hidden, true);
  assert.equal(get('entry').hidden, true);
  const text = get('account').text();
  assert.match(text, /Your account/);
  assert.match(text, /ann@example\.test\s+✓\s*Verified/);
  assert.match(text, /Password\s+✓\s*Set/);
  assert.match(text, /login\.example\.test\s+added 2026-12-11 10:15 UTC/);
  assert.match(text, /◆\s*This device\s+Test browser/);
  assert.match(text, /Other browser/);
  assert.match(text, /2026-12-14 10:00 UTC/);
  assert.deepEqual(get('account').all(node => node.name === 'theme').map(node => node.value), ['system', 'light', 'dark']);
  assert.equal(get('account').all(node => node.name === 'theme').find(node => node.checked).value, 'system');
  assert.match(get('account-nav').text(), /Signed in as\s+Ann Example/);
});

test('the account panel is not shown to a signed-out visitor, who returns to it after signing in', async () => {
  const state = {account: null};
  const server = signedIn(state, {
    'GET /v1/me': () => state.account ?? problem(401, 'Sign in to continue', 'signin'),
    'POST /auth/password': () => { state.account = ann(); return {ok: true}; },
  });
  const {get, location} = await open(server);
  assert.equal(get('account').hidden, true);
  assert.equal(get('sign-in').hidden, false);
  await submit(get('sign-in').find(node => node.tagName === 'form'), {email: 'ann@example.test', password: 'a long password here'});
  assert.equal(location.hash, '#/account');
  assert.equal(get('account').hidden, false);
  assert.equal(get('account').field('name').value, 'Ann Example');
});

test('only a plain fragment route is returned to after sign-in', async () => {
  const state = {account: null};
  const server = signedIn(state, {
    'GET /v1/me': () => state.account ?? problem(401, 'Sign in to continue', 'signin'),
    'POST /auth/password': () => { state.account = ann(); return {ok: true}; },
  });
  const {get, location} = await launch(server.request, {hash: '#/x?next=<b>'});
  await flush();
  await submit(get('sign-in').find(node => node.tagName === 'form'), {email: 'ann@example.test', password: 'a long password here'});
  assert.equal(location.hash, '#/');
});

test('a name change is sent trimmed and shows in the top bar', async () => {
  const state = {account: ann()};
  const server = signedIn(state, {'PATCH /v1/me': body => { state.account = ann({name: body.name}); return state.account; }});
  const {get} = await open(server);
  await submit(formWith(get, 'name'), {name: '  Ann Lee '});
  assert.deepEqual(server.calls.find(call => call.method === 'PATCH').body, {name: 'Ann Lee'});
  assert.match(get('account-nav').text(), /Ann Lee/);
  assert.match(get('account').text(), /Done\.\s+Your name is saved/);
});

test('a wrong current password is reported and both password fields are cleared', async () => {
  const state = {account: ann()};
  const server = signedIn(state, {'PUT /v1/me/password': problem(403, 'The current password is incorrect', 'current_password')});
  const {get} = await open(server);
  const form = formWith(get, 'current');
  await submit(form, {current: 'not it', password: 'a brand new passphrase'});
  assert.match(get('account').text(), /Problem\.\s+The current password is incorrect/);
  assert.equal(form.field('current').value, '');
  assert.equal(form.field('password').value, '');
});

test('a changed password says how many other devices were signed out', async () => {
  const state = {account: ann()};
  const server = signedIn(state, {'PUT /v1/me/password': {ok: true, ended: 2}});
  const {get} = await open(server);
  await submit(formWith(get, 'current'), {current: 'old password here', password: 'a brand new passphrase'});
  assert.deepEqual(server.calls.find(call => call.method === 'PUT').body, {current: 'old password here', password: 'a brand new passphrase'});
  assert.match(get('account').text(), /Your password is changed\. 2 other devices were signed out\./);
});

test('a stale sign-in asks for the password in place, then repeats the change without retyping', async () => {
  const state = {account: ann()};
  let fresh = false;
  const server = signedIn(state, {
    'PUT /v1/me/password': () => fresh ? {ok: true, ended: 0} : problem(403, 'Sign in again to do this', 'recent_signin'),
    'POST /v1/me/reauth': body => { assert.equal(body.password, 'old password here'); fresh = true; return {ok: true}; },
  });
  const {get} = await open(server);
  const change = formWith(get, 'current');
  await submit(change, {current: 'old password here', password: 'a brand new passphrase'});
  assert.match(get('account').text(), /Confirm it is you first/);
  assert.equal(change.field('current').value, 'old password here', 'what was typed is kept');
  const confirm = formWith(get, 'confirm');
  assert.ok(confirm);
  await submit(confirm, {confirm: 'old password here'});
  const puts = server.calls.filter(call => call.method === 'PUT');
  assert.equal(puts.length, 2);
  assert.deepEqual(puts[1].body, puts[0].body);
  assert.match(get('account').text(), /Your password is changed/);
});

test('a person without a password is sent to the provider to confirm, not asked for one', async () => {
  const state = {account: ann({hasPassword: false, signInEmail: null})};
  const server = signedIn(state, {'POST /v1/me/password': problem(403, 'Sign in again to do this', 'recent_signin')});
  const {get} = await open(server);
  await submit(formWith(get, 'password'), {password: 'a long first password'});
  assert.equal(get('account').action(/Sign in again with your provider/).href, '/auth/login');
  assert.equal(formWith(get, 'confirm'), undefined);
});

test('a person who only signs in through a provider can add a first password for their verified email', async () => {
  const state = {account: ann({hasPassword: false, signInEmail: null, identities: [{id: 'f'.repeat(16), issuer: 'https://login.example.test', createdAt: '2026-12-11T10:15:00Z'}]})};
  const server = signedIn(state, {'POST /v1/me/password': () => { state.account = ann({identities: state.account.identities}); return {ok: true, signInEmail: 'ann@example.test'}; }});
  const {get} = await open(server);
  assert.match(get('account').text(), /Password\s+○\s*Not set/);
  assert.match(get('account').text(), /You will sign in with\s+ann@example\.test/);
  await submit(formWith(get, 'password'), {password: 'a long first password'});
  assert.deepEqual(server.calls.find(call => call.method === 'POST' && call.path === '/v1/me/password').body, {password: 'a long first password'});
  assert.match(get('account').text(), /Your password is added/);
  assert.match(get('account').text(), /Password\s+✓\s*Set/);
});

test('without a verified email there is no first-password form, and the reason is said', async () => {
  const state = {account: ann({hasPassword: false, emailVerified: false, signInEmail: null})};
  const {get} = await open(signedIn(state));
  assert.equal(formWith(get, 'password'), undefined);
  assert.match(get('account').text(), /has not verified ann@example\.test/);
  assert.match(get('account').text(), /◆\s*Not verified/);
});

test('an address that cannot be used is refused with the server words and nothing more', async () => {
  const state = {account: ann({hasPassword: false, signInEmail: null})};
  const server = signedIn(state, {'POST /v1/me/password': problem(409, 'This address cannot be used for password sign-in', 'address_unavailable')});
  const {get} = await open(server);
  const form = formWith(get, 'password');
  await submit(form, {password: 'a long first password'});
  assert.match(get('account').text(), /Problem\.\s+This address cannot be used for password sign-in\./);
  assert.equal(form.field('password').value, '');
});

test('the only way to sign in cannot be removed from the panel; another can', async () => {
  const identity = {id: 'f'.repeat(16), issuer: 'https://login.example.test', createdAt: '2026-12-11T10:15:00Z'};
  const state = {account: ann({hasPassword: false, identities: [identity]})};
  const {get} = await open(signedIn(state));
  assert.match(get('account').text(), /Your only way to sign in/);
  assert.throws(() => get('account').action(/^Remove$/));

  const both = {account: ann({identities: [identity]})};
  const server = signedIn(both, {['DELETE /v1/me/identities/' + identity.id]: () => { both.account = ann(); return {ok: true}; }});
  const page = await open(server);
  page.get('account').action(/^Remove$/).trigger('click');
  await flush();
  assert.match(page.get('account').text(), /The provider sign-in is removed/);
  assert.doesNotMatch(page.get('account').text(), /login\.example\.test/);
});

test('adding a provider sign-in sends the browser to the address the server gives', async () => {
  const state = {account: ann()};
  const server = signedIn(state, {'POST /v1/me/identities/link': {url: 'https://login.example.test/auth?state=x'}});
  const {get, location} = await open(server);
  let went;
  location.assign = url => { went = url; };
  get('account').action(/^Add a provider sign-in$/).trigger('click');
  await flush();
  assert.equal(went, 'https://login.example.test/auth?state=x');
});

test('the result of a link attempt is said once, with a shape and a word', async () => {
  const state = {account: ann()};
  const {get, location} = await launch(signedIn(state).request, {search: '?link=taken'});
  await flush();
  assert.equal(location.hash, '#/account');
  assert.match(get('account').text(), /Problem\.\s+That provider sign-in already belongs to someone else/);
  assert.equal(location.search, '');
  const done = await launch(signedIn(state).request, {search: '?link=done'});
  await flush();
  assert.match(done.get('account').text(), /Done\.\s+The provider sign-in is added/);
});

test('signing out one other device, and all the others, refreshes the list', async () => {
  const state = {account: ann(), sessions: sessions([other])};
  const server = signedIn(state, {
    ['DELETE /v1/me/sessions/' + other.id]: () => { state.sessions = sessions(); return {ok: true}; },
    'DELETE /v1/me/sessions': () => { state.sessions = sessions(); return {ended: 1}; },
  });
  const {get} = await open(server);
  get('account').action(/^Sign out$/).trigger('click');
  await flush();
  assert.match(get('account').text(), /That device is signed out/);
  assert.doesNotMatch(get('account').text(), /Other browser/);
  assert.throws(() => get('account').action(/all other devices/), 'nothing else to sign out');

  state.sessions = sessions([other]);
  const again = await open(server);
  again.get('account').action(/all other devices/).trigger('click');
  await flush();
  assert.match(again.get('account').text(), /1 other device is signed out/);
});

test('signing out this device returns to the signed-out page', async () => {
  const state = {account: ann()};
  const {get, location, document} = await open(signedIn(state, {
    'GET /v1/me': () => state.account,
    ['DELETE /v1/me/sessions/' + 'a'.repeat(64)]: () => { state.account = problem(401, 'Sign in to continue', 'signin'); return {ok: true}; },
  }));
  get('account').action(/Sign out here/).trigger('click');
  await flush();
  assert.equal(location.hash, '#/');
  assert.equal(get('account').hidden, true);
  assert.equal(get('sign-in').hidden, false);
  const again = get('sign-in').find(node => node.tagName === 'form');
  assert.ok(again, 'the sign-in form is shown again');
  assert.equal(again.field('email').value, '');
  assert.equal(again.field('password').value, '');
  assert.equal(document.focused.getAttribute('id') ?? document.focused.id, 'sign-in-title', 'the sign-in panel is brought into view, not left below the scroll');
});

test('after signing in and out again, no typed secret is left and the sign-in form is back', async () => {
  const state = {account: null};
  const server = signedIn(state, {
    'GET /v1/me': () => state.account ?? problem(401, 'Sign in to continue', 'signin'),
    'POST /auth/password': () => { state.account = ann(); return {ok: true}; },
    ['DELETE /v1/me/sessions/' + 'a'.repeat(64)]: () => { state.account = null; return {ok: true}; },
  });
  const {get, location} = await launch(server.request, {hash: '#/account'});
  await flush();
  const form = get('sign-in').find(node => node.tagName === 'form');
  await submit(form, {email: 'ann@example.test', password: 'a long password here'});
  assert.equal(location.hash, '#/account');
  assert.equal(form.field('password').value, '', 'the password is cleared once it was used');
  assert.equal(get('sign-in').all(node => node.name === 'password').length, 0, 'the panel is emptied once signed in');
  get('account').action(/Sign out here/).trigger('click');
  await flush();
  const fresh = get('sign-in').find(node => node.tagName === 'form');
  assert.equal(fresh.field('email').value, '');
  assert.equal(fresh.field('password').value, '');
});

test('a failing server is not reported as being signed out', async () => {
  const server = signedIn({}, {'GET /v1/me': problem(500, 'The server could not complete this request.')});
  const {get} = await launch(server.request);
  await flush();
  assert.match(get('sign-in').text(), /could not check whether you are signed in/);
});

test('choosing a theme applies it and remembers it, and a saved one applies at start', async () => {
  const state = {account: ann()};
  const {get, document, storage} = await open(signedIn(state));
  get('account').all(node => node.name === 'theme').find(node => node.value === 'dark').trigger('change');
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(storage.get('envsync-theme'), 'dark');
  const next = await open(signedIn(state), {stored: {'envsync-theme': 'light'}});
  assert.equal(next.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(next.get('account').all(node => node.name === 'theme').find(node => node.checked).value, 'light');
});

test('with accounts off a saved theme is not applied and the account panel never loads', async () => {
  const server = fakeServer({'GET /v1/auth/methods': {oidc: false}});
  const {document} = await launch(server.request, {stored: {'envsync-theme': 'dark'}, hash: '#/account'});
  await flush();
  assert.equal(document.documentElement.getAttribute('data-theme'), null);
  assert.deepEqual(server.paths(), ['GET /v1/auth/methods']);
});

test('a sign-in panel without a provider shows no stray text', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts({oidc: false}), 'GET /v1/me': problem(401, 'Sign in to continue', 'signin')});
  const {get} = await launch(server.request);
  await flush();
  assert.doesNotMatch(get('sign-in').text(), /false|undefined|null/);
});
