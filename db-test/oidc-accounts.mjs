import assert from 'node:assert/strict';
import {after, before, beforeEach, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {boot as bootServer, strong, stopAll} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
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
  await stopAll();
  await db.drop();
});

/** @param {{signup?: 'invite' | 'open'}} [options] */
const boot = options => bootServer(store, options);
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

/** Everything a stolen cookie could reach: the project list, a scan list, activity and a policy edit. */
async function reach(app, token) {
  const headers = {cookie: '__Host-envsync=' + token};
  const get = async path => (await fetch(app.base + path, {headers})).status;
  return {
    projects: await get('/v1/me/projects'),
    scans: await get('/v1/projects/billing/scans'),
    activity: await get('/v1/projects/billing/activity'),
    policy: (await fetch(app.base + '/v1/projects/billing/policy', {
      method: 'PATCH', headers: {...headers, origin: 'https://envsync.example.test', 'if-match': '"0"', 'content-type': 'application/merge-patch+json'},
      body: JSON.stringify({mode: 'blocking'}),
    })).status,
  };
}
const open = {projects: 200, scans: 200, activity: 200, policy: 200};
const shut = {projects: 401, scans: 401, activity: 401, policy: 401};

test('project access from oidc.json ends when the database session ends, expires or loses its identity', async () => {
  const app = await boot();
  const claims = {sub: 'maintainer-subject', email: 'm@example.test', email_verified: true, name: 'Mo'};
  assert.equal((await app.signInWith(claims)).headers.get('location'), '/');
  const token = app.jar.get('__Host-envsync');
  assert.deepEqual(await reach(app, token), open, 'a live session reaches the project');

  await db.admin.query("UPDATE envsync_sessions SET expires_at = now() - interval '1 minute'");
  assert.deepEqual(await reach(app, token), shut, 'an expired session reaches nothing');

  app.jar.clear();
  await app.signInWith(claims);
  const second = app.jar.get('__Host-envsync');
  await db.admin.query('DELETE FROM envsync_sessions');
  assert.deepEqual(await reach(app, second), shut, 'a deleted session reaches nothing');

  app.jar.clear();
  await app.signInWith(claims);
  const third = app.jar.get('__Host-envsync');
  assert.equal((await reach(app, third)).projects, 200);
  await db.admin.query('DELETE FROM envsync_identities');
  assert.equal((await reach(app, third)).projects, 401, 'a session whose identity was removed has no projects');
});

test('a stolen cookie loses project access when its owner ends other sessions', async () => {
  const app = await boot();
  const claims = {sub: 'maintainer-subject', email: 'm@example.test', email_verified: true};
  await app.signInWith(claims);
  const stolen = app.jar.get('__Host-envsync');
  const {rows: [user]} = await db.admin.query('SELECT id FROM envsync_users');
  const phone = await postgresSessions(store).create(user.id);
  app.jar.set('__Host-envsync', phone);
  assert.equal((await app.send('DELETE', '/v1/me/sessions')).status, 200);
  assert.deepEqual(await reach(app, stolen), shut);
  assert.equal((await reach(app, phone)).projects, 200, 'the session that asked keeps its access');
});

test('a person who signs in by password has the projects of their linked identity', async () => {
  const app = await boot();
  await app.signInWith({sub: 'maintainer-subject', email: 'pw@example.test', email_verified: true});
  assert.equal((await app.post('/v1/me/password', {password: strong})).status, 200);
  app.jar.clear();
  assert.equal((await app.post('/auth/password', {email: 'pw@example.test', password: strong})).status, 200);
  assert.deepEqual((await (await app.get('/v1/me/projects')).json()).items, [{project: 'billing', role: 'maintainer'}]);
});

test('signing in through the provider returns to the page that was asked for, for a new person and a returning one', async () => {
  const app = await boot();
  const claims = {sub: 'subject-back', email: 'back@example.test', email_verified: true, name: 'Back'};
  const first = await app.signInWith(claims, '/auth/login?return=' + encodeURIComponent('#/projects/billing'));
  assert.equal(first.headers.get('location'), '/#/projects/billing');
  app.jar.clear();
  assert.equal((await app.signInWith(claims, '/auth/login?return=' + encodeURIComponent('#/account'))).headers.get('location'), '/#/account');
  app.jar.clear();
  for (const bad of ['https://example.invalid/', '//example.invalid', '/account', '#/a b']) {
    assert.equal((await app.signInWith(claims, '/auth/login?return=' + encodeURIComponent(bad))).headers.get('location'), '/', bad);
    app.jar.clear();
  }
  assert.equal((await app.signInWith(claims)).headers.get('location'), '/', 'without one it goes to the start page, as before');
});

test('a sign-in started by a script carries the page too, and a choice that is waiting keeps it', async () => {
  const app = await boot();
  const started = await app.post('/auth/oidc/start', {returnTo: '#/people'});
  assert.equal(started.status, 200);
  const location = new URL((await started.json()).url);
  assert.equal(location.search.includes('people'), false);
  app.nonce = location.searchParams.get('nonce');
  app.claims = {sub: 'subject-script', email: 'script@example.test', email_verified: true};
  assert.equal((await app.get('/auth/callback?code=c&state=' + location.searchParams.get('state'))).headers.get('location'), '/#/people');

  await app.post('/auth/register', {email: 'held@example.test', name: 'Held', password: strong});
  app.jar.clear();
  const choice = await app.signInWith({sub: 'subject-held', email: 'held@example.test', email_verified: true}, '/auth/login?return=' + encodeURIComponent('#/people'));
  assert.equal(choice.headers.get('location'), '/?sign-in=choose');
  const made = await app.post('/auth/oidc/continue', {});
  assert.deepEqual(await made.json(), {ok: true, returnTo: '#/people'});
  assert.equal((await boot().then(other => other.post('/auth/oidc/start', {returnTo: 5}))).status, 200, 'a return that is not valid is left out, not an error');
});
