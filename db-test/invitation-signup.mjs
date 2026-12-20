import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, origin, stopAll, strong} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
});
after(async () => {
  await stopAll();
  await db.drop();
});

/** A browser with a person registered and signed in. */
async function person(name) {
  const app = await boot(store);
  assert.equal((await app.post('/auth/register', {email: name.toLowerCase() + '@example.test', name, password: strong})).status, 201);
  app.id = (await (await app.get('/v1/me')).json()).id;
  return app;
}

test('with sign-up by invitation only, an invitation makes the account and the membership together, and a bad one makes neither', async () => {
  const ann = await person('Annreg');
  const org = await (await ann.post('/v1/organizations', {name: 'Registering'})).json();
  const make = async (body = {}) => (await (await ann.post('/v1/organizations/' + org.id + '/invitations', body)).json());
  const closed = await boot(store, {signup: 'invite'});
  const email = name => name + '@example.test';
  assert.equal((await closed.post('/auth/register', {email: email('nocode'), password: strong})).status, 403);

  const code = await make({role: 'administrator'});
  const joined = await closed.post('/auth/register', {email: email('invited'), name: 'Invited', password: strong, invitation: code.code});
  assert.equal(joined.status, 201);
  assert.deepEqual((await joined.json()).organization, {id: org.id, address: org.address, name: 'Registering', role: 'administrator'});
  assert.deepEqual((await (await closed.get('/v1/organizations')).json()).items.map(item => item.role), ['administrator']);

  const spent = await boot(store, {signup: 'invite'});
  const again = await spent.post('/auth/register', {email: email('second'), password: strong, invitation: code.code});
  assert.deepEqual([again.status, (await again.json()).code], [401, 'invitation']);
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_users WHERE sign_in_email = $1', [email('second')])).rowCount, 0, 'no account was made');
  const both = await spent.post('/auth/register', {email: email('both'), password: strong, invitation: 'join-AAAA-BBBB-CCCC-DDDD', code: 'AAAA-BBBB-CCCC-DDDD'});
  assert.equal(both.status, 400);

  const taken = await make();
  const clash = await spent.post('/auth/register', {email: email('invited'), password: strong, invitation: taken.code});
  assert.equal(clash.status, 409);
  assert.equal((await db.admin.query('SELECT uses FROM envsync_invitations WHERE id = $1', [taken.id])).rows[0].uses, 0, 'a clash on the address leaves the invitation usable');
});

test('two people registering with a one-use invitation at once: one account is made, the other leaves nothing', async () => {
  const ann = await person('Annrace');
  const org = await (await ann.post('/v1/organizations', {name: 'Racing'})).json();
  const code = (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json()).code;
  const browsers = await Promise.all([boot(store, {signup: 'invite'}), boot(store, {signup: 'invite'})]);
  const answers = await Promise.all(browsers.map((app, index) => app.post('/auth/register', {email: 'racer' + index + '@example.test', password: strong, invitation: code})));
  assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 401]);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_users WHERE sign_in_email LIKE 'racer%'")).rows[0].n, 1);
});

/** A provider round trip that starts the way the sign-in page does, carrying an invitation; returns the callback response. */
async function through(app, claims, body) {
  const started = await app.post('/auth/oidc/start', body);
  assert.equal(started.status, 200);
  const location = new URL((await started.json()).url);
  app.nonce = location.searchParams.get('nonce');
  app.claims = claims;
  return app.get('/auth/callback?code=c&state=' + location.searchParams.get('state'));
}
const roleIn = async (org, subject) => (await db.admin.query(`SELECT m.role FROM envsync_members m JOIN envsync_identities i ON i.user_id = m.user_id
  WHERE m.organization_id = $1 AND i.subject = $2`, [org, subject])).rows[0]?.role ?? null;

test('provider sign-in with an invitation makes the account and joins, even when sign-up is by invitation only', async () => {
  const ann = await person('Annoidc');
  const org = await (await ann.post('/v1/organizations', {name: 'Federated'})).json();
  const make = async (body = {}) => (await (await ann.post('/v1/organizations/' + org.id + '/invitations', body)).json());
  const closed = await boot(store, {signup: 'invite'});
  assert.equal((await closed.signInWith({sub: 'nobody', email: 'nobody@example.test', email_verified: true})).headers.get('location'), '/?sign-in=invite_only');
  assert.equal(await roleIn(org.id, 'nobody'), null);

  const bad = await closed.post('/auth/oidc/start', {invitation: 'join-AAAA-BBBB-CCCC-DDDD'});
  assert.deepEqual([bad.status, (await bad.json()).code], [404, 'invitation']);

  const code = await make({maxUses: 2});
  const callback = await through(closed, {sub: 'fresh', email: 'fresh@example.test', email_verified: true, name: 'Fresh'}, {invitation: code.code, returnTo: '#/people'});
  assert.equal(callback.headers.get('location'), '/?joined=' + encodeURIComponent(org.address) + '#/people');
  assert.ok(closed.jar.get('__Host-envsync'));
  assert.equal(await roleIn(org.id, 'fresh'), 'member');

  // A person who already has an account signs in and joins with the same code; the code is the person's, not the identity's.
  const known = await boot(store, {signup: 'invite'});
  await through(known, {sub: 'fresh', email: 'fresh@example.test', email_verified: true}, {});
  const other = await (await ann.post('/v1/organizations', {name: 'Second'})).json();
  const second = (await (await ann.post('/v1/organizations/' + other.id + '/invitations', {})).json());
  const again = await through(known, {sub: 'fresh', email: 'fresh@example.test', email_verified: true}, {invitation: second.code});
  assert.equal(again.headers.get('location'), '/?joined=' + encodeURIComponent(other.address));
  assert.equal(await roleIn(other.id, 'fresh'), 'member');
});

test('an invitation that is revoked while the person is at the provider fails without blocking an existing person, and a new one gets no account', async () => {
  const ann = await person('Annlate');
  const org = await (await ann.post('/v1/organizations', {name: 'Late'})).json();
  const make = async () => (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json());
  const app = await boot(store, {signup: 'invite'});
  const first = await make();
  const started = await app.post('/auth/oidc/start', {invitation: first.code});
  const url = new URL((await started.json()).url);
  await ann.send('DELETE', '/v1/organizations/' + org.id + '/invitations/' + first.id);
  app.nonce = url.searchParams.get('nonce');
  app.claims = {sub: 'toolate', email: 'late@example.test', email_verified: true};
  const refused = await app.get('/auth/callback?code=c&state=' + url.searchParams.get('state'));
  assert.equal(refused.headers.get('location'), '/?sign-in=invite_only');
  assert.equal((await db.admin.query("SELECT 1 FROM envsync_identities WHERE subject = 'toolate'")).rowCount, 0);

  await through(app, {sub: 'listed-subject', email: 'listed@example.test', email_verified: true}, {});
  const second = await make();
  app.jar.clear();
  const again = await through(app, {sub: 'listed-subject', email: 'listed@example.test', email_verified: true}, {invitation: second.code});
  assert.equal(again.headers.get('location'), '/?joined=' + encodeURIComponent(org.address));
  app.jar.clear();
  const third = await make();
  await ann.send('DELETE', '/v1/organizations/' + org.id + '/invitations/' + third.id);
  const started2 = await app.post('/auth/oidc/start', {invitation: third.code});
  assert.equal(started2.status, 404, 'a revoked code is refused before the provider is visited');
});

test('a choice that is waiting keeps the invitation, and continuing joins', async () => {
  await db.admin.query('DELETE FROM envsync_limits');
  const ann = await person('Annchoice');
  const org = await (await ann.post('/v1/organizations', {name: 'Choosing'})).json();
  const code = (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json()).code;
  const app = await boot(store, {signup: 'invite'});
  await app.post('/auth/register', {email: 'held@example.test', name: 'Held', password: strong, invitation: (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json()).code});
  app.jar.clear();
  const choice = await through(app, {sub: 'subject-held', email: 'held@example.test', email_verified: true}, {invitation: code});
  assert.equal(choice.headers.get('location'), '/?sign-in=choose');
  const made = await app.post('/auth/oidc/continue', {});
  const body = await made.json();
  assert.deepEqual([made.status, body.ok, body.organization.id, body.organization.role], [201, true, org.id, 'member']);
  assert.equal(await roleIn(org.id, 'subject-held'), 'member');
});

test('an invitation whose maker lost their authority makes no account through the provider, even on an invitation-only server', async () => {
  const ann = await person('Annowner');
  const org = await (await ann.post('/v1/organizations', {name: 'Departing'})).json();
  const closed = await boot(store, {signup: 'invite'});
  const adminCode = (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {role: 'administrator'})).json()).code;
  const joined = await closed.post('/auth/register', {email: 'departing-admin@example.test', name: 'Departing', password: strong, invitation: adminCode});
  assert.equal(joined.status, 201);
  const adminId = (await (await closed.get('/v1/me')).json()).id;
  const leaked = (await (await closed.post('/v1/organizations/' + org.id + '/invitations', {maxUses: 100})).json()).code;

  // Three strangers each start at the provider while the invitation is still good ...
  const strangers = await Promise.all([1, 2, 3].map(async n => {
    const app = await boot(store, {signup: 'invite'});
    const started = await app.post('/auth/oidc/start', {invitation: leaked});
    assert.equal(started.status, 200);
    const url = new URL((await started.json()).url);
    app.nonce = url.searchParams.get('nonce');
    app.claims = {sub: 'stranger-' + n, email: 'stranger' + n + '@example.test', email_verified: true};
    return {app, state: url.searchParams.get('state')};
  }));
  // ... and the administrator is removed before they come back.
  assert.equal((await ann.send('DELETE', '/v1/organizations/' + org.id + '/members/' + adminId)).status, 200);
  const results = await Promise.all(strangers.map(({app, state}) => app.get('/auth/callback?code=c&state=' + state)));
  for (const [index, result] of results.entries()) {
    assert.equal(result.headers.get('location'), '/?sign-in=invite_only');
    assert.equal(strangers[index].app.jar.get('__Host-envsync'), undefined, 'no session');
  }
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_identities WHERE subject LIKE 'stranger-%'")).rows[0].n, 0, 'no account exists');

  // And a start after the removal is refused up front, as before.
  const later = await boot(store, {signup: 'invite'});
  assert.equal((await later.post('/auth/oidc/start', {invitation: leaked})).status, 404);
});

test('strangers using one single-use invitation at the provider at once: one account, the rest none', async () => {
  const ann = await person('Annsingle');
  const org = await (await ann.post('/v1/organizations', {name: 'Single'})).json();
  const code = (await (await ann.post('/v1/organizations/' + org.id + '/invitations', {})).json()).code;
  const strangers = await Promise.all([1, 2, 3, 4].map(async n => {
    const app = await boot(store, {signup: 'invite'});
    const url = new URL((await (await app.post('/auth/oidc/start', {invitation: code})).json()).url);
    app.nonce = url.searchParams.get('nonce');
    app.claims = {sub: 'single-' + n, email: 'single' + n + '@example.test', email_verified: true};
    return {app, state: url.searchParams.get('state')};
  }));
  await Promise.all(strangers.map(({app, state}) => app.get('/auth/callback?code=c&state=' + state)));
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_identities WHERE subject LIKE 'single-%'")).rows[0].n, 1);
  assert.equal(strangers.filter(({app}) => app.jar.get('__Host-envsync')).length, 1);
});
