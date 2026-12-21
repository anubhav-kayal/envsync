import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresSessions, sessionCookieName, tokenDigest} from '../src/server/sessions.mjs';
import {stopAll} from './lib/accounts-server.mjs';
import {inDatabase, inLogs, newCanary} from './lib/canary.mjs';
import {metricsToken, vaultFixture} from './lib/vault-fixture.mjs';

let fixture;
let app;
let env;
const canary = newCanary();
const base = '/v1/projects/billing/environments/';
const values = slug => base + slug + '/values';
before(async () => {
  fixture = await vaultFixture({http: true});
  app = fixture.app;
  env = await fixture.make('Production');
  const saved = await fixture.values.save('billing', env.slug, /** @type {any} */ ({sets: [['DATABASE_URL', canary], ['API.KEY', 'two words "quoted" $HOME'], ['MULTI', 'one\ntwo']], renames: [], removes: []}), null, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  assert.equal(saved.keys, 3);
  // Everyone has a second factor and has passed it, except where a test takes that away.
  for (const who of Object.keys(fixture.people)) await verify(who);
});
after(async () => {
  await stopAll();
  await fixture.db.drop();
});

async function verify(who, until = "now() + interval '10 minutes'") {
  await fixture.db.admin.query('UPDATE envsync_users SET has_factor = true WHERE id = $1', [who]);
  await fixture.db.admin.query(`UPDATE envsync_sessions SET verified_until = ${until} WHERE digest = $1`, [tokenDigest(fixture.people[who])]);
}
const get = (who, query = '') => fixture.as(who, values(env.slug) + query);
const keyed = async (who, permissions) => {
  app.jar.clear();
  app.jar.set(sessionCookieName, fixture.people[who]);
  const made = await (await app.post('/v1/me/keys', {name: 'Reads ' + permissions.join(), permissions})).json();
  app.jar.clear();
  return made.key;
};
const withKey = (key, query = '') => fetch(app.base + values(env.slug) + query, {headers: {authorization: 'Bearer ' + key}});

test('maintainers and consumers read the values as JSON and as dotenv, in entry order, with the revision as ETag', async () => {
  for (const who of ['maintainer', 'consumer', 'owner']) {
    const json = await get(who);
    assert.equal(json.status, 200, who);
    assert.equal(json.headers.get('cache-control'), 'no-store');
    const body = await json.json();
    assert.deepEqual(Object.keys(body.values), ['DATABASE_URL', 'API.KEY', 'MULTI']);
    assert.equal(body.values.DATABASE_URL, canary);
    assert.equal(body.values.MULTI, 'one\ntwo');
    assert.equal(json.headers.get('etag'), '"' + body.revision + '"');
  }
  const dotenv = await get('consumer', '?format=dotenv');
  assert.match(dotenv.headers.get('content-type') ?? '', /^text\/plain/);
  // A value with a quote or a dollar sign is single-quoted, so Node's own loader and the common ones read it unchanged.
  assert.equal(await dotenv.text(), 'DATABASE_URL="' + canary + '"\nAPI.KEY=\'two words "quoted" $HOME\'\nMULTI="one\\ntwo"\n');
  assert.equal((await get('consumer', '?format=other')).status, 400);
  const held = await fixture.as('consumer', values(env.slug), 'GET');
  const again = await fetch(app.base + values(env.slug), {headers: {cookie: sessionCookieName + '=' + fixture.people.consumer, 'if-none-match': held.headers.get('etag') ?? ''}});
  assert.equal(again.status, 304);
  assert.equal((await again.text()), '');
});

test('every read is recorded before the values are sent, naming who and how many, never a value', async () => {
  const before = (await fixture.db.admin.query("SELECT count(*)::int AS n FROM envsync_activity WHERE action = 'values.read'")).rows[0].n;
  assert.equal((await get('consumer', '?format=dotenv')).status, 200);
  const {rows} = await fixture.db.admin.query("SELECT actor_kind, actor_id, subject_id, detail FROM envsync_activity WHERE action = 'values.read' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(rows[0], {actor_kind: 'person', actor_id: 'consumer', subject_id: env.slug, detail: {format: 'dotenv', revision: env.revision + 1, keys: 3}});
  assert.equal((await fixture.db.admin.query("SELECT count(*)::int AS n FROM envsync_activity WHERE action = 'values.read'")).rows[0].n, before + 1);
  const shown = await (await fixture.as('maintainer', '/v1/projects/billing/activity?action=values.read')).text();
  assert.match(shown, /values\.read/);
  assert.equal(shown.includes(canary), false);
});

test('a viewer sees names and cannot read values, even after Verify', async () => {
  const names = await get('viewer', '?format=names');
  assert.equal(names.status, 200);
  const listed = (await names.json()).names;
  assert.deepEqual(listed.map(/** @param {any} item */ item => [item.name, item.portable]), [['DATABASE_URL', true], ['API.KEY', false], ['MULTI', true]]);
  for (const item of listed) assert.match(item.updatedAt, /^\d{4}-\d\d-\d\dT[\d:]+\.\d{6}Z$/, 'each name says when it was last stored');
  for (const query of ['', '?format=dotenv']) {
    const answer = await get('viewer', query);
    assert.equal(answer.status, 403);
    assert.equal((await answer.text()).includes(canary), false);
  }
  assert.equal((await get('outsider-nobody')).status, 401);
});

test('file credentials can never read values, though a reader may list names', async () => {
  for (const token of ['r'.repeat(32), 'w'.repeat(32)]) {
    for (const query of ['', '?format=dotenv']) {
      const answer = await fetch(app.base + values(env.slug) + query, {headers: {authorization: 'Bearer ' + token}});
      assert.equal(answer.status, 401);
      assert.equal((await answer.text()).includes(canary), false);
    }
  }
  assert.equal((await fetch(app.base + values(env.slug) + '?format=names', {headers: {authorization: 'Bearer ' + 'r'.repeat(32)}})).status, 200);
});

test('an access key needs values:read and never reaches further than its owner, and needs no Verify', async () => {
  const reads = await keyed('maintainer', ['values:read']);
  const reports = await keyed('maintainer', ['reports:read']);
  const viewers = await keyed('viewer', ['values:read']);
  await fixture.db.admin.query("UPDATE envsync_sessions SET verified_until = NULL");
  await fixture.db.admin.query("UPDATE envsync_users SET has_factor = false");
  assert.equal((await (await withKey(reads)).json()).values.DATABASE_URL, canary);
  assert.equal((await withKey(reads, '?format=dotenv')).status, 200);
  assert.equal((await withKey(reports)).status, 403);
  assert.equal((await withKey(reports, '?format=names')).status, 200, 'names need only reports:read');
  assert.equal((await withKey(viewers)).status, 403, 'a viewer\'s key cannot read what a viewer cannot');
});

test('a person without a second factor can neither make a key that reads values nor read through one', async () => {
  await fixture.db.admin.query("UPDATE envsync_users SET has_factor = false WHERE id = 'consumer'");
  app.jar.clear();
  app.jar.set(sessionCookieName, fixture.people.consumer);
  const refused = await app.post('/v1/me/keys', {name: 'No factor', permissions: ['values:read']});
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, 'factor_required');
  assert.equal((await app.post('/v1/me/keys', {name: 'Reports', permissions: ['reports:read']})).status, 201, 'other keys are unaffected');
  app.jar.clear();
  await fixture.db.admin.query("UPDATE envsync_users SET has_factor = true WHERE id = 'consumer'");
});

test('a person reads values only with a second factor that passed Verify on this session in the last ten minutes', async () => {
  await fixture.db.admin.query("UPDATE envsync_sessions SET verified_until = NULL");
  await fixture.db.admin.query("UPDATE envsync_users SET has_factor = false");
  const none = await get('maintainer');
  assert.equal(none.status, 403);
  assert.equal((await none.json()).code, 'factor_required');
  await fixture.db.admin.query("UPDATE envsync_users SET has_factor = true WHERE id = 'maintainer'");
  const unverified = await get('maintainer');
  assert.equal(unverified.status, 403);
  assert.equal((await unverified.json()).code, 'verify_required');
  await verify('maintainer');
  assert.equal((await get('maintainer')).status, 200);
  const other = await postgresSessions(fixture.store).create('maintainer');
  app.jar.clear();
  app.jar.set(sessionCookieName, other);
  assert.equal((await app.get(values(env.slug))).status, 403, 'verifying one session leaves another locked');
  await verify('maintainer', "now() - interval '1 second'");
  assert.equal((await get('maintainer')).status, 403, 'a check that has run out');
  assert.equal((await get('maintainer', '?format=names')).status, 200, 'names never need Verify');
  await verify('maintainer');
});

test('a failed activity write returns no values', async () => {
  const role = '"' + fixture.db.roleName + '"';
  await fixture.db.admin.query(`REVOKE INSERT ON envsync_activity FROM ${role}`);
  let answer = new Response(null);
  const logged = await inLogs(canary, async () => { answer = await get('maintainer'); });
  await fixture.db.admin.query(`GRANT INSERT ON envsync_activity TO ${role}`);
  assert.equal(answer.status, 500);
  const text = await answer.text();
  assert.equal(text.includes(canary), false);
  assert.equal(text.includes('DATABASE_URL'), false);
  assert.equal(logged, false);
  assert.equal((await get('maintainer')).status, 200, 'and works again once recording does');
});

test('a ciphertext moved to another row fails to open, and nothing is sent', async () => {
  const other = await fixture.make('Staging');
  await fixture.values.save('billing', other.slug, /** @type {any} */ ({sets: [['DATABASE_URL', 'staging-value']], renames: [], removes: []}), null, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  const [moved] = await fixture.rows(other.slug);
  const original = (await fixture.rows(env.slug))[0];
  await fixture.db.admin.query('UPDATE envsync_values SET sealed = $1 WHERE environment_id = $2 AND key = $3', [moved.sealed, original.environment_id, original.key]);
  const answer = await get('maintainer');
  await fixture.db.admin.query('UPDATE envsync_values SET sealed = $1 WHERE environment_id = $2 AND key = $3', [original.sealed, original.environment_id, original.key]);
  assert.equal(answer.status, 500);
  assert.equal((await answer.text()).includes('staging-value'), false);
  assert.equal((await get('maintainer')).status, 200);
});

test('a stored value appears nowhere but in the answer to a permitted read', async () => {
  for (const who of ['viewer', 'consumer', 'maintainer']) {
    await get(who);
    await get(who, '?format=dotenv');
  }
  assert.deepEqual(await inDatabase(fixture.db.admin, canary), [], 'database');
  const log = await (await fixture.as('owner', '/v1/projects/billing/activity?limit=100')).text();
  assert.equal(log.includes(canary), false, 'activity');
  const metrics = await (await fetch(app.base + '/metrics', {headers: {authorization: 'Bearer ' + metricsToken}})).text();
  assert.equal(metrics.includes(canary), false, 'metrics');
  assert.match(metrics, /route="values"/);
});

test('a save moves the stamp of the names it touched and leaves the others as they were', async () => {
  const stamps = async () => Object.fromEntries((await (await get('viewer', '?format=names')).json()).names.map(/** @param {any} item */ item => [item.name, item.updatedAt]));
  const before = await stamps();
  const next = await fixture.make('Stamps');
  await fixture.values.save('billing', next.slug, /** @type {any} */ ({sets: [['ONE', '1'], ['TWO', '2']], renames: [], removes: []}), null, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  const first = (await fixture.values.names('billing', next.slug)).names;
  await fixture.values.save('billing', next.slug, /** @type {any} */ ({sets: [['TWO', 'changed']], renames: [], removes: []}), null, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  const second = (await fixture.values.names('billing', next.slug)).names;
  assert.equal(second.find(/** @param {any} item */ item => item.name === 'ONE').updatedAt, first.find(/** @param {any} item */ item => item.name === 'ONE').updatedAt);
  assert.notEqual(second.find(/** @param {any} item */ item => item.name === 'TWO').updatedAt, first.find(/** @param {any} item */ item => item.name === 'TWO').updatedAt);
  assert.deepEqual(await stamps(), before, 'another environment is not touched');
});
