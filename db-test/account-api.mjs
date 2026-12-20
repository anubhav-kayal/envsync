import assert from 'node:assert/strict';
import {after, before, beforeEach, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {createPasswordHasher} from '../src/server/passwords.mjs';
import {postgresPeople} from '../src/server/accounts.mjs';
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

/** @param {{signup?: 'invite' | 'open', afterVerify?: () => Promise<void>}} [options] */
const boot = options => bootServer(store, options);
/** A server with Ann registered and signed in. */
async function withAnn() {
  const app = await boot();
  assert.equal((await app.post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong})).status, 201);
  return app;
}
/** A second browser for the same person. */
async function second(app) {
  const other = await boot();
  assert.equal((await other.post('/auth/password', {email: 'ann@example.test', password: strong})).status, 200);
  return other;
}

test('the account answers need a session, and show the person without any secret', async () => {
  const app = await withAnn();
  const me = await (await app.get('/v1/me')).json();
  assert.deepEqual([me.email, me.signInEmail, me.name, me.hasPassword, me.hasFactor, me.identities], ['ann@example.test', 'ann@example.test', 'Ann', true, false, []]);
  assert.ok(!JSON.stringify(me).includes('scrypt'));
  const anonymous = await boot();
  const refused = await anonymous.get('/v1/me');
  assert.equal(refused.status, 401);
  assert.equal((await refused.json()).code, 'signin');
  assert.equal((await anonymous.get('/v1/me/sessions')).status, 401);
});

test('changes to the account check the origin and the content type before anything else', async () => {
  const app = await withAnn();
  assert.equal((await app.send('PATCH', '/v1/me', {name: 'X'}, {origin: 'https://elsewhere.example'})).status, 403);
  assert.equal((await app.send('PATCH', '/v1/me', {name: 'X'}, {'content-type': 'text/plain'})).status, 415);
  assert.equal((await app.send('DELETE', '/v1/me/sessions', undefined, {origin: undefined})).status, 403);
  assert.equal((await app.send('PUT', '/v1/me', {name: 'X'})).status, 405);
  assert.equal((await db.admin.query('SELECT name FROM envsync_users')).rows[0].name, 'Ann');
});

test('a person renames themselves, with the same limits as at sign-up', async () => {
  const app = await withAnn();
  const done = await app.send('PATCH', '/v1/me', {name: '  Ann Lee '});
  assert.equal(done.status, 200);
  assert.equal((await done.json()).name, 'Ann Lee');
  assert.equal((await app.send('PATCH', '/v1/me', {name: 'x'.repeat(101)})).status, 400);
  assert.equal((await app.send('PATCH', '/v1/me', {name: 'bad\nname'})).status, 400);
  assert.equal((await app.send('PATCH', '/v1/me', [])).status, 400);
});

test('changing a password needs the current one, and ends the other sessions but not this one', async () => {
  const app = await withAnn();
  const other = await second(app);
  const mine = app.jar.get('__Host-envsync');
  const theirs = other.jar.get('__Host-envsync');
  assert.equal((await app.send('PUT', '/v1/me/password', {current: 'not the password', password: 'a brand new passphrase'})).status, 403);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: strong, password: 'short'})).status, 400);
  const changed = await app.send('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'});
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).ended, 1);
  assert.ok(await postgresSessions(store).find(mine), 'this session carries on');
  assert.equal(await postgresSessions(store).find(theirs), null, 'the other one ended');
  assert.equal((await other.get('/v1/me')).status, 401);
  const again = await boot();
  assert.equal((await again.post('/auth/password', {email: 'ann@example.test', password: strong})).status, 401);
  assert.equal((await again.post('/auth/password', {email: 'ann@example.test', password: 'a brand new passphrase'})).status, 200);
});

test('wrong current passwords are counted and then blocked', async () => {
  const app = await withAnn();
  let last;
  for (let index = 0; index < 10; index++) last = await app.send('PUT', '/v1/me/password', {current: 'wrong password ' + index, password: 'a brand new passphrase'});
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'})).status, 429);
});

test('sessions are listed with the current one marked, and one or all others can be ended', async () => {
  const app = await withAnn();
  const other = await second(app);
  const third = await second(app);
  const list = await (await app.get('/v1/me/sessions')).json();
  assert.equal(list.items.length, 3);
  assert.equal(list.items.filter(item => item.current).length, 1);
  for (const item of list.items) assert.match(item.id, /^[a-f0-9]{64}$/);
  const victim = list.items.find(item => !item.current);
  assert.equal((await app.send('DELETE', '/v1/me/sessions/' + victim.id)).status, 200);
  assert.equal((await app.send('DELETE', '/v1/me/sessions/' + victim.id)).status, 404, 'already gone');
  assert.equal((await app.send('DELETE', '/v1/me/sessions/' + '0'.repeat(64))).status, 404);
  const ended = await (await app.send('DELETE', '/v1/me/sessions')).json();
  assert.equal(ended.ended, 1);
  assert.equal((await app.get('/v1/me')).status, 200, 'this session carries on');
  assert.deepEqual([(await other.get('/v1/me')).status, (await third.get('/v1/me')).status], [401, 401], 'both others are signed out');
  const own = (await (await app.get('/v1/me/sessions')).json()).items[0];
  const out = await app.send('DELETE', '/v1/me/sessions/' + own.id);
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await app.get('/v1/me')).status, 401);
});

test('nobody can end or list another person\'s sessions', async () => {
  const ann = await withAnn();
  const bob = await boot();
  await bob.post('/auth/register', {email: 'bob@example.test', name: 'Bob', password: strong});
  const annSession = (await (await ann.get('/v1/me/sessions')).json()).items[0].id;
  assert.equal((await bob.send('DELETE', '/v1/me/sessions/' + annSession)).status, 404);
  assert.equal((await ann.get('/v1/me')).status, 200);
  const bobs = (await (await bob.get('/v1/me/sessions')).json()).items;
  assert.ok(bobs.every(item => item.id !== annSession));
});

test('identities are listed without their subject, and the last way to sign in cannot be removed', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-secret-1', email: 'bea@example.test', email_verified: true, name: 'Bea'});
  const me = await (await app.get('/v1/me')).json();
  assert.equal(me.hasPassword, false);
  assert.equal(me.identities.length, 1);
  assert.match(me.identities[0].id, /^[a-f0-9]{16}$/);
  assert.ok(!JSON.stringify(me).includes('subject-secret-1'));
  const last = await app.send('DELETE', '/v1/me/identities/' + me.identities[0].id);
  assert.equal(last.status, 409);
  assert.equal((await last.json()).code, 'last_sign_in_method');
  assert.equal((await app.send('DELETE', '/v1/me/identities/' + 'f'.repeat(16))).status, 404);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'})).status, 409, 'no password to change');
});

test('linking another identity starts a provider flow bound to the signed-in person, and removing one keeps the rest', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-a', email: 'bea@example.test', email_verified: true, name: 'Bea'});
  const started = await app.send('POST', '/v1/me/identities/link');
  assert.equal(started.status, 200);
  const {url} = await started.json();
  assert.equal(new URL(url).searchParams.get('scope'), 'openid email profile');
  // The provider returns a different identity (even a different address): it joins this account.
  app.nonce = new URL(url).searchParams.get('nonce');
  app.claims = {sub: 'subject-b', email: 'other@example.test', email_verified: true};
  const done = await app.get('/auth/callback?code=c&state=' + new URL(url).searchParams.get('state'));
  assert.equal(done.headers.get('location'), '/?link=done');
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_users')).rows[0].n, 1);
  const me = await (await app.get('/v1/me')).json();
  assert.equal(me.identities.length, 2);
  assert.equal((await app.send('DELETE', '/v1/me/identities/' + me.identities[0].id)).status, 200);
  assert.equal((await (await app.get('/v1/me')).json()).identities.length, 1);
});

test('an identity that already belongs to someone else is not moved by linking', async () => {
  const bea = await boot();
  await bea.signInWith({sub: 'subject-bea', email: 'bea@example.test', email_verified: true});
  const cy = await boot();
  await cy.signInWith({sub: 'subject-cy', email: 'cy@example.test', email_verified: true});
  const {url} = await (await cy.send('POST', '/v1/me/identities/link')).json();
  cy.nonce = new URL(url).searchParams.get('nonce');
  cy.claims = {sub: 'subject-bea'};
  const refused = await cy.get('/auth/callback?code=c&state=' + new URL(url).searchParams.get('state'));
  assert.equal(refused.headers.get('location'), '/?link=taken');
  assert.equal((await (await cy.get('/v1/me')).json()).identities.length, 1);
  assert.equal((await (await bea.get('/v1/me')).json()).identities.length, 1);
});

test('a link flow started by one person cannot be finished from another person\'s session', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-bea', email: 'bea@example.test', email_verified: true});
  const {url} = await (await app.send('POST', '/v1/me/identities/link')).json();
  const flow = app.jar.get('__Host-envsync-flow');
  app.jar.clear();
  await app.signInWith({sub: 'subject-cy', email: 'cy@example.test', email_verified: true});
  app.jar.set('__Host-envsync-flow', flow);
  app.nonce = new URL(url).searchParams.get('nonce');
  app.claims = {sub: 'subject-new'};
  const done = await app.get('/auth/callback?code=c&state=' + new URL(url).searchParams.get('state'));
  assert.equal(done.headers.get('location'), '/?link=failed');
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_identities WHERE subject = 'subject-new'")).rows[0].n, 0);
});

const age = (minutes, digestOf) => db.admin.query("UPDATE envsync_sessions SET authenticated_at = now() - make_interval(mins => $1) WHERE digest = $2", [minutes, digestOf]);
const digestOf = app => app.send('GET', '/v1/me/sessions').then(async response => (await response.json()).items.find(item => item.current).id);

test('sensitive changes need a sign-in within ten minutes, and nothing else does', async () => {
  const app = await withAnn();
  await age(11, await digestOf(app));
  for (const [method, path, body] of [
    ['PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'}],
    ['POST', '/v1/me/identities/link', undefined],
    ['DELETE', '/v1/me/identities/' + 'a'.repeat(16), undefined],
  ]) {
    const refused = await app.send(method, path, body);
    assert.equal(refused.status, 403, method + ' ' + path);
    assert.equal((await refused.json()).code, 'recent_signin');
  }
  assert.equal((await app.send('PATCH', '/v1/me', {name: 'Ann Lee'})).status, 200);
  assert.equal((await app.get('/v1/me/sessions')).status, 200);
  assert.equal((await app.send('DELETE', '/v1/me/sessions')).status, 200);
  // The old password still works: the refused change did nothing.
  assert.equal((await (await boot()).post('/auth/password', {email: 'ann@example.test', password: strong})).status, 200);
});

test('entering the password again, or signing in again, makes a stale session recent', async () => {
  const app = await withAnn();
  await age(11, await digestOf(app));
  assert.equal((await app.send('POST', '/v1/me/reauth', {password: 'not the password'})).status, 403);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'})).status, 403);
  assert.equal((await app.send('POST', '/v1/me/reauth', {password: strong})).status, 200);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'})).status, 200);

  await age(11, await digestOf(app));
  assert.equal((await app.send('PUT', '/v1/me/password', {current: 'a brand new passphrase', password: 'yet another passphrase'})).status, 403);
  assert.equal((await app.post('/auth/password', {email: 'ann@example.test', password: 'a brand new passphrase'})).status, 200);
  assert.equal((await app.send('PUT', '/v1/me/password', {current: 'a brand new passphrase', password: 'yet another passphrase'})).status, 200);
});

test('a provider-only person re-proves by signing in again with the provider', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-bea', email: 'bea@example.test', email_verified: true});
  await age(11, await digestOf(app));
  assert.equal((await app.send('POST', '/v1/me/identities/link')).status, 403);
  const again = await app.send('POST', '/v1/me/reauth', {password: strong});
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'no_password');
  await app.signInWith({sub: 'subject-bea', email: 'bea@example.test', email_verified: true});
  assert.equal((await app.send('POST', '/v1/me/identities/link')).status, 200);
});

test('a refused sensitive change is refused before the password is checked or counted', async () => {
  const app = await withAnn();
  await age(11, await digestOf(app));
  const before = (await db.admin.query('SELECT count(*)::int AS n FROM envsync_limits')).rows[0].n;
  for (let index = 0; index < 12; index++) await app.send('PUT', '/v1/me/password', {current: 'wrong ' + index, password: 'a brand new passphrase'});
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_limits')).rows[0].n, before);
});

test('a provider-only person sets a first password with their own verified email as the sign-in address', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-cy', email: 'Cy@Example.test', email_verified: true, name: 'Cy'});
  const other = await boot();
  await other.signInWith({sub: 'subject-cy', email: 'cy@example.test', email_verified: true});
  assert.equal((await app.send('POST', '/v1/me/password', {password: 'short'})).status, 400);
  assert.equal((await app.send('POST', '/v1/me/password', {password: strong}, {origin: 'https://elsewhere.example'})).status, 403);
  const done = await app.send('POST', '/v1/me/password', {password: strong});
  assert.equal(done.status, 200);
  assert.equal((await done.json()).signInEmail, 'cy@example.test');
  const me = await (await app.get('/v1/me')).json();
  assert.deepEqual([me.hasPassword, me.signInEmail], [true, 'cy@example.test']);
  assert.equal((await other.get('/v1/me')).status, 401, 'other sessions end');
  assert.equal((await app.get('/v1/me')).status, 200, 'this one carries on');
  assert.equal((await (await boot()).post('/auth/password', {email: 'cy@example.test', password: strong})).status, 200);
  const again = await app.send('POST', '/v1/me/password', {password: 'another long passphrase'});
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'has_password');
});

test('a first password needs a recent sign-in and a verified email', async () => {
  const app = await boot();
  await app.signInWith({sub: 'subject-di', email: 'di@example.test', email_verified: true});
  await age(11, await digestOf(app));
  const stale = await app.send('POST', '/v1/me/password', {password: strong});
  assert.equal(stale.status, 403);
  assert.equal((await stale.json()).code, 'recent_signin');
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_credentials')).rows[0].n, 0);

  const unverified = await boot();
  await unverified.signInWith({sub: 'subject-ed', email: 'ed@example.test', email_verified: false});
  const refused = await unverified.send('POST', '/v1/me/password', {password: strong});
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, 'no_verified_email');
  const none = await boot();
  await none.signInWith({sub: 'subject-fay'});
  assert.equal((await none.send('POST', '/v1/me/password', {password: strong})).status, 409);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_credentials')).rows[0].n, 0);
});

test('a first password is refused, without saying who holds the address, when it is another person\'s sign-in address', async () => {
  const holder = await boot();
  assert.equal((await holder.post('/auth/register', {email: 'gus@example.test', name: 'Gus', password: strong})).status, 201);
  // Gus's address is held as a password sign-in address; a provider person who separately proves the same address verified.
  const app = await boot();
  await app.signInWith({sub: 'subject-gus', email: 'gus@example.test', email_verified: true});
  assert.equal((await app.get('/v1/auth/oidc/pending')).status, 200, 'the clash is offered, nothing is linked');
  assert.equal((await app.post('/auth/oidc/continue', {})).status, 201);
  const result = await app.send('POST', '/v1/me/password', {password: 'another long passphrase'});
  assert.equal(result.status, 409);
  const body = await result.json();
  assert.equal(body.code, 'address_unavailable');
  assert.doesNotMatch(JSON.stringify(body), /gus|Gus|account|person|in use|taken|already/i);
  const mine = await (await app.get('/v1/me')).json();
  assert.equal(mine.hasPassword, false);
  assert.equal(mine.signInEmail, null);
  assert.equal((await (await boot()).post('/auth/password', {email: 'gus@example.test', password: strong})).status, 200, 'the holder is unchanged');
});

test('a password changed between the check and the session leaves no session made with the old password', async () => {
  let change;
  const app = await boot({afterVerify: async () => { await change?.(); }});
  assert.equal((await app.post('/auth/register', {email: 'race@example.test', name: 'Rae', password: strong})).status, 201);
  const {rows: [user]} = await db.admin.query('SELECT id FROM envsync_users');
  app.jar.clear();
  await db.admin.query('DELETE FROM envsync_sessions');
  change = async () => {
    change = undefined;
    await postgresPeople(store).setPassword(user.id, await createPasswordHasher().hash('a completely new password'));
  };
  const attempt = await app.post('/auth/password', {email: 'race@example.test', password: strong});
  assert.equal(attempt.status, 401);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_sessions')).rows[0].n, 0, 'no session was made');
  assert.equal(app.jar.get('__Host-envsync'), undefined);
  assert.equal((await app.post('/auth/password', {email: 'race@example.test', password: 'a completely new password'})).status, 200);
});

test('a hash upgrade, a session and a link each refuse a hash that is no longer the stored one', async () => {
  const people = postgresPeople(store);
  const sessions = postgresSessions(store);
  const hasher = createPasswordHasher();
  const old = await hasher.hash('the old password here');
  const made = await people.register({email: 'ver@example.test', name: 'Vee', hash: old});
  const fresh = await hasher.hash('the new password here');
  await people.setPassword(made.id, fresh);
  assert.equal(await people.upgradeHash(made.id, old, await hasher.hash('the old password here')), false, 'an old password is not written back');
  assert.equal(await sessions.create(made.id, {passwordHash: old}), null);
  assert.equal(await people.linkIdentity(made.id, 'https://login.example.test', 'late', old), 'changed');
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_identities')).rows[0].n, 0);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_sessions')).rows[0].n, 0);
  assert.ok(await sessions.create(made.id, {passwordHash: fresh}));
  assert.equal(await people.upgradeHash(made.id, fresh, old), true);
});
