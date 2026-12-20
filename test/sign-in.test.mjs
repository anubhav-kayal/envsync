import assert from 'node:assert/strict';
import test from 'node:test';
import {fakeServer, flush, launch, problem} from '../test-support/dom-stub.mjs';

const accounts = (extra = {}) => ({oidc: true, password: true, signup: 'invite', ...extra});
const signedOut = () => problem(401, 'Sign in to continue', 'signin');

/** Types into a form, submits it and waits for the answer. */
async function submit(form, values) {
  for (const [name, value] of Object.entries(values)) form.field(name).value = value;
  form.trigger('submit');
  await flush();
}

test('with accounts off the page has no account area, no sign-in panel and no account request', async () => {
  const server = fakeServer({'GET /v1/auth/methods': {oidc: false}});
  const {get} = await launch(server.request);
  await flush();
  assert.deepEqual(server.paths(), ['GET /v1/auth/methods']);
  assert.equal(get('sign-in').children.length, 0);
  assert.equal(get('account-nav').children.length, 0);
  assert.notEqual(get('account-nav').hidden, false);
});

test('a provider without accounts does not ask who is signed in', async () => {
  const server = fakeServer({'GET /v1/auth/methods': {oidc: true}, 'GET /v1/me/projects': {items: []}});
  const {get} = await launch(server.request);
  await flush();
  assert.deepEqual(server.paths(), ['GET /v1/auth/methods', 'GET /v1/me/projects']);
  assert.equal(get('sso').hidden, false);
});

test('a signed-out visitor sees the sample report with the sign-in panel beside it', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts(), 'GET /v1/me': signedOut});
  const {get} = await launch(server.request);
  await flush();
  assert.equal(get('sign-in').hidden, false);
  assert.equal(get('scope').textContent, 'Sample project / Billing');
  assert.equal(get('checks').children.length, 4);
  assert.match(get('sign-in').text(), /Sign in/);
  assert.equal(get('sign-in').action(/provider/).href, '/auth/login');
  assert.equal(get('account-nav').action(/^Sign in$/).href, '#/sign-in');
  assert.equal(get('sso').hidden, undefined);
});

test('signing in posts the form, then shows the person and a sign-out form', async () => {
  let signedIn = false;
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': () => signedIn ? {id: 'u1', name: 'Asha Example', email: 'asha@example.test'} : signedOut(),
    'POST /auth/password': () => { signedIn = true; return {ok: true}; },
    'GET /v1/me/projects': {items: []},
  });
  const {get, location} = await launch(server.request, {hash: '#/sign-in'});
  await flush();
  await submit(get('sign-in').find(node => node.tagName === 'form'), {email: ' asha@example.test ', password: 'a long password here'});
  const post = server.calls.find(call => call.path === '/auth/password');
  assert.deepEqual(post.body, {email: 'asha@example.test', password: 'a long password here'});
  assert.equal(get('sign-in').hidden, true);
  assert.match(get('account-nav').text(), /Asha Example/);
  const form = get('account-nav').find(node => node.tagName === 'form');
  assert.equal(form.action, '/auth/logout');
  assert.equal(form.method, 'post');
  assert.equal(location.hash, '#/');
});

test('a wrong password and an unknown address look the same, and the password is cleared', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'POST /auth/password': () => problem(401, 'Email or password is incorrect', 'credentials'),
  });
  const {get} = await launch(server.request);
  await flush();
  const form = get('sign-in').find(node => node.tagName === 'form');
  const shown = [];
  for (const email of ['asha@example.test', 'nobody@example.test']) {
    await submit(form, {email, password: 'not the password'});
    const alert = get('sign-in').find(node => node.getAttribute('role') === 'alert');
    shown.push(alert.text());
    assert.equal(form.field('password').value, '');
  }
  assert.equal(shown[0], shown[1]);
  assert.match(shown[0], /Problem\..*Email or password is incorrect\./);
  assert.equal(get('sign-in').hidden, false);
  assert.notEqual(form.find(node => node.type === 'submit').disabled, true);
});

test('a limited sign-in says how long to wait', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'POST /auth/password': () => problem(429, 'Too many attempts', 'limited', {'retry-after': '41'}),
  });
  const {get} = await launch(server.request);
  await flush();
  await submit(get('sign-in').find(node => node.tagName === 'form'), {email: 'a@example.test', password: 'x'});
  assert.match(get('sign-in').text(), /Too many attempts\. Try again in 41 seconds\./);
});

test('a server that cannot be reached is reported without leaking anything', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts(), 'GET /v1/me': signedOut});
  const {get} = await launch((path, options) => {
    if (path === '/auth/password') throw new TypeError('network down');
    return server.request(path, options);
  });
  await flush();
  await submit(get('sign-in').find(node => node.tagName === 'form'), {email: 'a@example.test', password: 'secret value here'});
  assert.match(get('sign-in').text(), /could not be reached/);
  assert.doesNotMatch(get('sign-in').text(), /secret value here/);
});

test('with invitation-only sign-up the setup code is required and sent', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'POST /auth/register': {ok: true},
  });
  const {get} = await launch(server.request);
  await flush();
  get('sign-in').action(/setup code/).trigger('click');
  const form = get('sign-in').find(node => node.tagName === 'form');
  assert.equal(form.field('code').required, true);
  assert.match(get('sign-in').text(), /Create your account/);
  await submit(form, {name: 'Asha', email: 'asha@example.test', password: 'a long password here', code: ' ABCD-EFGH '});
  assert.deepEqual(server.calls.find(call => call.path === '/auth/register').body,
    {name: 'Asha', email: 'asha@example.test', password: 'a long password here', code: 'ABCD-EFGH'});
});

test('with open sign-up the code is optional and left out when empty', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts({signup: 'open'}),
    'GET /v1/me': signedOut,
    'POST /auth/register': problem(409, 'That address is already registered', 'address_taken'),
  });
  const {get} = await launch(server.request);
  await flush();
  get('sign-in').action(/Create an account/).trigger('click');
  const form = get('sign-in').find(node => node.tagName === 'form');
  assert.equal(form.field('code').required, false);
  await submit(form, {name: '', email: 'asha@example.test', password: 'a long password here', code: ''});
  assert.equal('code' in server.calls.find(call => call.path === '/auth/register').body, false);
  assert.match(get('sign-in').text(), /already registered/);
});

test('a recovery code sets a new password and returns to sign-in with a confirmation', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'POST /auth/recover': {ok: true},
  });
  const {get} = await launch(server.request);
  await flush();
  get('sign-in').action(/forgot/).trigger('click');
  await submit(get('sign-in').find(node => node.tagName === 'form'), {code: 'ABCD-EFGH', password: 'a brand new password'});
  assert.deepEqual(server.calls.find(call => call.path === '/auth/recover').body, {code: 'ABCD-EFGH', password: 'a brand new password'});
  assert.match(get('sign-in').text(), /Done\.\s+Your password is changed/);
  assert.match(get('sign-in').text(), /Sign in/);
});

test('an invitation-only provider refusal is explained and the address is cleaned', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts(), 'GET /v1/me': signedOut});
  const {get, location} = await launch(server.request, {search: '?sign-in=invite_only'});
  await flush();
  assert.match(get('sign-in').text(), /only accepts invited people/);
  assert.equal(location.search, '');
});

test('when a provider address is already held, nothing links until the person chooses', async () => {
  let signedIn = false;
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': () => signedIn ? {id: 'u1', name: 'Asha', email: 'asha@example.test'} : signedOut(),
    'GET /v1/auth/oidc/pending': {email: 'asha@example.test', name: 'Asha E.', verified: true},
    'POST /auth/oidc/link': () => { signedIn = true; return {ok: true}; },
    'POST /auth/oidc/continue': () => { signedIn = true; return {ok: true}; },
    'GET /v1/me/projects': {items: []},
  });
  const {get} = await launch(server.request, {search: '?sign-in=choose'});
  await flush();
  const text = get('sign-in').text();
  assert.match(text, /Choose how to continue/);
  assert.match(text, /Asha E\. · asha@example\.test/);
  assert.match(text, /Nothing is linked until you choose/);
  assert.equal(server.paths().filter(path => path.startsWith('POST')).length, 0);
  const [link, separate] = get('sign-in').all(node => node.tagName === 'form');
  assert.equal(link.field('email').value, 'asha@example.test');
  await submit(link, {password: 'the old password here'});
  assert.deepEqual(server.calls.find(call => call.path === '/auth/oidc/link').body, {email: 'asha@example.test', password: 'the old password here'});
  assert.equal(server.paths().includes('POST /auth/oidc/continue'), false);
  assert.equal(get('sign-in').hidden, true);
  assert.ok(separate);
});

test('continuing as a separate account sends an empty choice', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'GET /v1/auth/oidc/pending': {email: 'asha@example.test', name: '', verified: false},
    'POST /auth/oidc/continue': problem(409, 'That identity is already in use', 'identity_taken'),
  });
  const {get} = await launch(server.request, {search: '?sign-in=choose'});
  await flush();
  assert.match(get('sign-in').text(), /address not verified/);
  const [, separate] = get('sign-in').all(node => node.tagName === 'form');
  separate.trigger('submit');
  await flush();
  assert.deepEqual(server.calls.find(call => call.path === '/auth/oidc/continue').body, {});
  assert.match(get('sign-in').text(), /already in use/);
});

test('an expired provider choice returns to sign-in with an explanation', async () => {
  const server = fakeServer({
    'GET /v1/auth/methods': accounts(),
    'GET /v1/me': signedOut,
    'GET /v1/auth/oidc/pending': problem(404, 'No sign-in is waiting', 'expired'),
  });
  const {get} = await launch(server.request, {search: '?sign-in=choose'});
  await flush();
  assert.match(get('sign-in').text(), /Problem\.\s+That provider sign-in has expired/);
  assert.ok(get('sign-in').find(node => node.name === 'password'));
});

test('the sign-in link in the top bar puts the cursor in the email field', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts(), 'GET /v1/me': signedOut});
  const {get, location, document} = await launch(server.request);
  await flush();
  location.hash = '#/sign-in';
  assert.equal(document.focused, get('sign-in').field('email'));
});

test('registering and linking clear the typed password, and a rebuilt form after sign-out holds none', async () => {
  let signedIn = false;
  const server = fakeServer({
    'GET /v1/auth/methods': accounts({signup: 'open'}),
    'GET /v1/me': () => signedIn ? {id: 'u1', name: 'Asha', email: 'asha@example.test'} : signedOut(),
    'GET /v1/auth/oidc/pending': {email: 'asha@example.test', name: 'Asha', verified: true},
    'POST /auth/register': () => { signedIn = true; return {ok: true}; },
    'POST /auth/oidc/link': () => { signedIn = true; return {ok: true}; },
    'GET /v1/me/projects': {items: []},
  });
  const registering = await launch(server.request);
  await flush();
  {
    registering.get('sign-in').action(/Create an account/).trigger('click');
    const form = registering.get('sign-in').find(node => node.tagName === 'form');
    await submit(form, {name: 'Asha', email: 'asha@example.test', password: 'a long password here'});
    assert.equal(form.field('password').value, '');
    assert.equal(registering.get('sign-in').all(node => node.name === 'password').length, 0);
  }
  signedIn = false;
  const linking = await launch(server.request, {search: '?sign-in=choose'});
  await flush();
  const [link] = linking.get('sign-in').all(node => node.tagName === 'form');
  await submit(link, {password: 'the old password here'});
  assert.equal(link.field('password').value, '');
  assert.equal(linking.get('sign-in').all(node => node.name === 'password').length, 0);
});

test('the provider link comes back to the page a signed-out visitor asked for, and only to a page of this app', async () => {
  const server = fakeServer({'GET /v1/auth/methods': accounts(), 'GET /v1/me': signedOut});
  const asked = await launch(server.request, {hash: '#/projects/billing'});
  await flush();
  assert.equal(asked.get('sign-in').action(/provider/).href, '/auth/login?return=' + encodeURIComponent('#/projects/billing'));
  const plain = await launch(server.request, {hash: '#/sign-in'});
  await flush();
  assert.equal(plain.get('sign-in').action(/provider/).href, '/auth/login');
});
