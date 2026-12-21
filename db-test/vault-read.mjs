import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {sessionCookieName, tokenDigest} from '../src/server/sessions.mjs';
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
  assert.equal(await dotenv.text(), 'DATABASE_URL="' + canary + '"\nAPI.KEY="two words \\"quoted\\" \\$HOME"\nMULTI="one\\ntwo"\n');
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
  assert.deepEqual((await names.json()).names, [{name: 'DATABASE_URL', portable: true}, {name: 'API.KEY', portable: false}, {name: 'MULTI', portable: true}]);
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
