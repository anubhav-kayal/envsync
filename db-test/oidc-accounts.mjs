import assert from 'node:assert/strict';
import {after, before, beforeEach, test} from 'node:test';
import {createAccounts, postgresPeople} from '../src/server/accounts.mjs';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {createOIDC} from '../src/server/oidc.mjs';
import {createPasswordHasher} from '../src/server/passwords.mjs';
import {application} from '../src/server/server.mjs';
import {postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const origin = 'https://envsync.example.test';
const strong = 'correct horse battery';
const config = {
  origin, issuer: 'https://login.example.test', authorizationEndpoint: 'https://login.example.test/auth',
  tokenEndpoint: 'https://login.example.test/token', jwksUri: 'https://login.example.test/jwks', clientId: 'envsync',
  members: {'listed-subject': [{project: 'billing', role: 'viewer'}]},
};
let db;
let store;
const running = [];
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const runtime = db.runtime();
  await verifyRestrictedRole(runtime, {accounts: true});
  store = postgresStore(runtime);
});
beforeEach(async () => {
  await db.admin.query('DELETE FROM envsync_users');
  await db.admin.query('DELETE FROM envsync_challenges');
  await db.admin.query('DELETE FROM envsync_limits');
});
after(async () => {
  for (const server of running) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await db.drop();
});

/** A server whose provider answers with whatever `app.claims` holds, so no network is involved. */
/** @param {{signup?: 'invite' | 'open'}} [options] */
async function boot({signup = 'open'} = {}) {
  /** @type {any} */
  const app = {claims: {}, nonce: ''};
  let accounts;
  const oidc = createOIDC(config, 'secret', new Map([['billing', {}]]),
    async () => Response.json({id_token: 'fixture'}), /** @type {any} */ (async () => ({payload: {...app.claims, nonce: app.nonce}})),
    {accounts: true, onSignIn: (claims, request, flow) => accounts.oidcSignIn(claims, request, flow)});
  const trustedProxies = parseTrustedProxies('none');
  accounts = createAccounts({
    people: postgresPeople(store), sessions: postgresSessions(store), hasher: createPasswordHasher(), limits: store.limits,
    origin, trustedProxies, signup, listed: subject => oidc.listed(subject),
  });
  const server = application({metricsToken: undefined, projects: new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]]), store, oidc, accounts, limits: store.limits, trustedProxies});
  running.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  app.base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  app.jar = new Map();
  const remember = response => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...value] = pair.split('=');
      if (/Max-Age=0/i.test(line) || !value.join('=')) app.jar.delete(name);
      else app.jar.set(name, value.join('='));
    }
    return response;
  };
  const cookies = () => [...app.jar].map(([name, value]) => name + '=' + value).join('; ');
  app.get = async path => remember(await fetch(app.base + path, {redirect: 'manual', headers: {cookie: cookies()}}));
  app.post = async (path, body, extra = {}) => remember(await fetch(app.base + path, {
    method: 'POST', redirect: 'manual', headers: {origin, 'content-type': 'application/json', cookie: cookies(), ...extra}, body: JSON.stringify(body),
  }));
  /** A whole provider round trip with these claims; returns the callback response. */
  app.signInWith = async claims => {
    const start = await app.get('/auth/login');
    const location = new URL(start.headers.get('location'));
    app.nonce = location.searchParams.get('nonce');
    app.claims = claims;
    return app.get('/auth/callback?code=c&state=' + location.searchParams.get('state'));
  };
  return app;
}
const count = async table => (await db.admin.query('SELECT count(*)::int AS n FROM ' + table)).rows[0].n;

test('a new identity makes an account and a database session, and the same identity signs in again', async () => {
  const app = await boot();
  const first = await app.signInWith({sub: 'subject-1', email: 'Bea@Example.test', email_verified: true, name: 'Bea'});
  assert.equal(first.status, 303);
  assert.equal(first.headers.get('location'), '/');
  assert.ok(app.jar.get('__Host-envsync'));
  const {rows: [user]} = await db.admin.query('SELECT * FROM envsync_users');
  assert.deepEqual([user.email, user.email_verified, user.sign_in_email, user.name], ['bea@example.test', true, null, 'Bea']);
  assert.ok(await postgresSessions(store).find(app.jar.get('__Host-envsync')));
  const again = await app.signInWith({sub: 'subject-1', email: 'other@example.test', email_verified: true});
  assert.equal(again.headers.get('location'), '/');
  assert.equal(await count('envsync_users'), 1, 'the same identity is the same person, whatever its claims now say');
  assert.equal(await count('envsync_identities'), 1);
});

test('only open sign-up or a listed subject may make an account; a listed subject keeps its project access', async () => {
  const app = await boot({signup: 'invite'});
  const refused = await app.signInWith({sub: 'stranger', email: 'x@example.test', email_verified: true});
  assert.equal(refused.headers.get('location'), '/?sign-in=invite_only');
  assert.equal(await count('envsync_users'), 0);
  assert.equal(app.jar.get('__Host-envsync'), undefined);
  const listed = await app.signInWith({sub: 'listed-subject', email: 'l@example.test', email_verified: true});
  assert.equal(listed.headers.get('location'), '/');
  assert.equal(await count('envsync_users'), 1);
  const projects = await app.get('/v1/me/projects');
  assert.deepEqual((await projects.json()).items, [{project: 'billing', role: 'viewer'}]);
});

test('matching email alone never links an identity', async () => {
  const app = await boot();
  const ann = await app.post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong});
  assert.equal(ann.status, 201);
  app.jar.clear();
  const clash = await app.signInWith({sub: 'subject-ann', email: 'ann@example.test', email_verified: true, name: 'Ann'});
  assert.equal(clash.headers.get('location'), '/?sign-in=choose');
  assert.equal(app.jar.get('__Host-envsync'), undefined, 'no session was started');
  assert.equal(await count('envsync_identities'), 0, 'nothing was linked');
  assert.equal(await count('envsync_users'), 1, 'and nothing was created');
  const waiting = await (await app.get('/v1/auth/oidc/pending')).json();
  assert.deepEqual(waiting, {email: 'ann@example.test', name: 'Ann', verified: true});
});

test('an unverified email cannot block a verified sign-up', async () => {
  const app = await boot();
  // Anyone may register an address they do not own; that must not stop its real owner from continuing.
  await app.post('/auth/register', {email: 'owner@example.test', name: 'Someone else', password: strong});
  app.jar.clear();
  await app.signInWith({sub: 'subject-owner', email: 'owner@example.test', email_verified: true, name: 'Owner'});
  const made = await app.post('/auth/oidc/continue', {});
  assert.equal(made.status, 201);
  const {rows} = await db.admin.query('SELECT email_verified, sign_in_email, name FROM envsync_users ORDER BY created_at');
  assert.deepEqual(rows.map(row => [row.email_verified, row.sign_in_email, row.name]), [[false, 'owner@example.test', 'Someone else'], [true, null, 'Owner']]);
  assert.equal(await count('envsync_identities'), 1);
  assert.ok(await postgresSessions(store).find(app.jar.get('__Host-envsync')));
  assert.equal(app.jar.get('__Host-envsync-signin'), undefined, 'the pending choice is gone');
});

test('a second verified claim for a held address continues separately, as unverified', async () => {
  const app = await boot();
  await app.signInWith({sub: 'one', email: 'shared@example.test', email_verified: true});
  app.jar.clear();
  assert.equal((await app.signInWith({sub: 'two', email: 'shared@example.test', email_verified: true})).headers.get('location'), '/?sign-in=choose');
  assert.equal((await app.post('/auth/oidc/continue', {})).status, 201);
  const {rows} = await db.admin.query('SELECT email_verified FROM envsync_users ORDER BY created_at');
  assert.deepEqual(rows.map(row => row.email_verified), [true, false]);
});

test('an unverified provider email never asks to choose and never counts as verified', async () => {
  const app = await boot();
  await app.post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong});
  app.jar.clear();
  const made = await app.signInWith({sub: 'subject-loose', email: 'ann@example.test', email_verified: false});
  assert.equal(made.headers.get('location'), '/');
  const {rows} = await db.admin.query("SELECT email_verified FROM envsync_users WHERE sign_in_email IS NULL");
  assert.deepEqual(rows, [{email_verified: false}]);
});

test('linking needs the password of the account it joins, then that identity signs in to it', async () => {
  const app = await boot();
  const registered = await app.post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong});
  assert.equal(registered.status, 201);
  app.jar.clear();
  await app.signInWith({sub: 'subject-ann', email: 'ann@example.test', email_verified: true});
  const wrong = await app.post('/auth/oidc/link', {email: 'ann@example.test', password: 'not the password'});
  assert.equal(wrong.status, 401);
  assert.equal(await count('envsync_identities'), 0);
  const linked = await app.post('/auth/oidc/link', {email: 'ann@example.test', password: strong});
  assert.equal(linked.status, 200);
  assert.equal(await count('envsync_users'), 1);
  assert.equal(await count('envsync_identities'), 1);
  app.jar.clear();
  assert.equal((await app.signInWith({sub: 'subject-ann', email: 'whatever@example.test', email_verified: true})).headers.get('location'), '/');
  const session = await postgresSessions(store).find(app.jar.get('__Host-envsync'));
  const {rows: [ann]} = await db.admin.query("SELECT id FROM envsync_users WHERE sign_in_email = 'ann@example.test'");
  assert.equal(session.userId, ann.id);
  assert.equal((await app.post('/auth/oidc/link', {email: 'ann@example.test', password: strong})).status, 410, 'the choice was spent');
});

test('the choice routes check the origin and need a live choice', async () => {
  const app = await boot();
  assert.equal((await app.post('/auth/oidc/continue', {})).status, 410);
  await app.signInWith({sub: 's', email: 's@example.test', email_verified: true});
  app.jar.clear();
  await app.signInWith({sub: 's2', email: 's@example.test', email_verified: true});
  assert.equal((await app.post('/auth/oidc/continue', {}, {origin: 'https://elsewhere.example'})).status, 403);
  assert.equal((await app.get('/v1/auth/oidc/pending')).status, 200, 'a refused request does not spend the choice');
  await db.admin.query("UPDATE envsync_challenges SET expires_at = now() - interval '1 minute'");
  assert.equal((await app.post('/auth/oidc/continue', {})).status, 410, 'an expired choice is gone');
  assert.equal(await count('envsync_users'), 1);
});
