import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {sessionCookieName} from '../src/server/sessions.mjs';
import {maxEnvironmentBytes} from '../src/vault-limits.mjs';
import {stopAll} from './lib/accounts-server.mjs';
import {inDatabase, inLogs, newCanary} from './lib/canary.mjs';
import {metricsToken, vaultFixture} from './lib/vault-fixture.mjs';

let fixture;
let app;
before(async () => {
  fixture = await vaultFixture({http: true});
  app = fixture.app;
});
after(async () => {
  await stopAll();
  await fixture.db.drop();
});

const base = '/v1/projects/billing/environments';
const save = (who, slug, body, revision, project = 'billing') => fixture.as(who, '/v1/projects/' + project + '/environments/' + slug + '/values', 'PATCH', body, revision === undefined ? {} : {'if-match': '"' + revision + '"'});
const as = (...call) => fixture.as(...call);
const make = name => fixture.make(name);

test('the route answers a maintainer\'s save with counts only, and a rename sends no value', async () => {
  const env = await make('Saving');
  const canary = newCanary();
  const answer = await save('maintainer', env.slug, {set: {FIRST: 'one', OLD_NAME: canary}}, env.revision);
  assert.equal(answer.status, 200);
  assert.deepEqual({...(await answer.json()), size: undefined}, {revision: env.revision + 1, keys: 2, size: undefined});
  assert.equal(answer.headers.get('etag'), '"' + (env.revision + 1) + '"');
  const renamed = await save('maintainer', env.slug, {rename: {OLD_NAME: 'NEW_NAME'}}, env.revision + 1);
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.text()).includes(canary), false);
  assert.equal(fixture.reads((await fixture.rows(env.slug))[1]), canary);
  assert.equal((await (await as('owner', base + '/' + env.slug)).json()).keys, 2);
});

test('a stale revision answers 412 with the current one, and parallel saves of one revision write one', async () => {
  const env = await make('Racing');
  assert.equal((await save('maintainer', env.slug, {set: {A: '1'}}, env.revision)).status, 200);
  const before = await fixture.rows(env.slug);
  const stale = await save('maintainer', env.slug, {set: {A: 'changed', B: '2'}}, env.revision);
  assert.equal(stale.status, 412);
  assert.equal(stale.headers.get('etag'), '"' + (env.revision + 1) + '"');
  assert.equal((await stale.json()).code, 'revision_stale');
  assert.deepEqual(await fixture.rows(env.slug), before, 'nothing was written');
  const answers = await Promise.all(Array.from({length: 6}, (_, index) => save('maintainer', env.slug, {set: {['P' + index]: 'x'}}, env.revision + 1).then(response => response.status)));
  assert.deepEqual(answers.toSorted(), [200, 412, 412, 412, 412, 412]);
  assert.equal((await fixture.rows(env.slug)).length, 2);
  assert.equal((await save('maintainer', env.slug, {set: {A: '1'}})).status, 428);
  assert.equal((await save('maintainer', env.slug, {set: {A: '1'}}, 'x')).status, 400);
});

test('a body over the size limit is refused whole', async () => {
  const env = await make('Big');
  const single = await save('maintainer', env.slug, {set: {X: 'y'.repeat(maxEnvironmentBytes + 300000)}}, env.revision);
  assert.equal(single.status, 413);
  assert.equal((await fixture.rows(env.slug)).length, 0);
});

test('only maintainers and keys with values:write save, and never a file credential', async () => {
  const env = await make('Roles');
  for (const who of ['consumer', 'viewer']) assert.equal((await save(who, env.slug, {set: {A: '1'}}, env.revision)).status, 403, who);
  assert.equal((await save(null, env.slug, {set: {A: '1'}}, env.revision)).status, 401);
  for (const token of ['w'.repeat(32), 'r'.repeat(32)]) {
    const answer = await fetch(app.base + base + '/' + env.slug + '/values', {method: 'PATCH', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json', 'if-match': '"1"'}, body: '{"set":{"A":"1"}}'});
    assert.equal(answer.status, 401, 'a file credential');
  }
  app.jar.set(sessionCookieName, fixture.people.maintainer);
  const writes = (await (await app.post('/v1/me/keys', {name: 'Writes', permissions: ['values:write']})).json()).key;
  const reportsOnly = (await (await app.post('/v1/me/keys', {name: 'Reports', permissions: ['reports:read']})).json()).key;
  app.jar.clear();
  const withKey = (key, rev) => fetch(app.base + base + '/' + env.slug + '/values', {method: 'PATCH', headers: {authorization: 'Bearer ' + key, 'content-type': 'application/json', 'if-match': '"' + rev + '"'}, body: '{"set":{"FROM_KEY":"1"}}'});
  assert.equal((await withKey(reportsOnly, env.revision)).status, 403);
  assert.equal((await withKey(writes, env.revision)).status, 200);
  assert.equal((await as('owner', '/v1/projects/nothing/environments/x/values', 'PATCH', {set: {A: '1'}}, {'if-match': '"1"'})).status, 404);
});

test('bad saves are refused with a code and write nothing', async () => {
  const env = await make('Bad');
  const send = body => save('owner', env.slug, body, env.revision);
  for (const [body, code] of [[{}, 'body'], [{set: {'1A': 'x'}}, 'name'], [{set: {A: 5}}, 'value'], [{set: {A: 'x\0y'}}, 'value'], [{set: {A: 'x'}, remove: ['A']}, 'overlap'],
    [{rename: {A: 'A'}}, 'name'], [{set: {A: 'x'}, other: 1}, 'body'], [{set: {A: 'x'.repeat(32769)}}, 'value'], [{remove: 'A'}, 'body']]) {
    const answer = await send(body);
    assert.equal(answer.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal((await answer.json()).code, code);
  }
  assert.equal((await save('owner', 'not-there', {set: {A: 'x'}}, 1)).status, 404);
  assert.equal((await fixture.rows(env.slug)).length, 0);
});

test('a stored value never appears in the database, logs, activity, metrics or error bodies', async () => {
  const env = await make('Canary');
  const canary = newCanary();
  // Positive controls: the searches do find a canary that is there.
  await fixture.db.admin.query("INSERT INTO envsync_settings(key, value) VALUES ('probe', $1)", [canary]);
  assert.deepEqual(await inDatabase(fixture.db.admin, canary), ['envsync_settings.value']);
  await fixture.db.admin.query("DELETE FROM envsync_settings WHERE key = 'probe'");
  assert.equal(await inLogs(canary, async () => console.log(canary)), true);
  const bodies = [];
  const logged = await inLogs(canary, async () => {
    bodies.push(await (await save('maintainer', env.slug, {set: {PLANTED: canary}}, env.revision)).text());
    bodies.push(await (await save('maintainer', env.slug, {set: {PLANTED: canary}}, env.revision)).text(), 'stale');
    bodies.push(await (await save('maintainer', env.slug, {set: {'bad name': canary}}, env.revision + 1)).text(), 'invalid');
    bodies.push(await (await save('consumer', env.slug, {set: {PLANTED: canary}}, env.revision + 1)).text(), 'forbidden');
    bodies.push(await (await save('maintainer', 'missing-env', {set: {PLANTED: canary}}, 1)).text(), 'missing');
    bodies.push(await (await save('maintainer', env.slug, {set: {PLANTED: canary}, rename: {PLANTED: 'X'}}, env.revision + 1)).text(), 'overlap');
    app.jar.clear();
    bodies.push(await (await fetch(app.base + base + '/' + env.slug + '/values', {method: 'PATCH', headers: {'content-type': 'application/json', 'if-match': '"1"'}, body: JSON.stringify({set: {PLANTED: canary}})})).text(), 'unauthenticated');
  });
  assert.equal(logged, false, 'logs');
  assert.deepEqual(await inDatabase(fixture.db.admin, canary), [], 'database');
  assert.equal(bodies.some(body => body.includes(canary)), false, 'responses and error bodies');
  const log = await (await as('maintainer', '/v1/projects/billing/activity?limit=100')).text();
  assert.equal(log.includes(canary), false, 'activity');
  assert.match(log, /values\.saved/);
  const entry = JSON.parse(log).items.find(item => item.action === 'values.saved');
  assert.deepEqual(entry.detail.set, ['PLANTED']);
  assert.equal(entry.subject.id, env.slug);
  const metrics = await (await fetch(app.base + '/metrics', {headers: {authorization: 'Bearer ' + metricsToken}})).text();
  assert.equal(metrics.includes(canary), false, 'metrics');
  assert.match(metrics, /route="values"/);
});
