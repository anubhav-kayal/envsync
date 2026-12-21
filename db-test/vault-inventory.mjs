import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {safeInventory} from '../src/server/report.mjs';
import {stopAll} from './lib/accounts-server.mjs';
import {newCanary} from './lib/canary.mjs';
import {vaultFixture} from './lib/vault-fixture.mjs';

let fixture;
before(async () => {
  fixture = await vaultFixture({http: true});
});
after(async () => {
  await stopAll();
  await fixture.db.drop();
});

const save = (slug, body, revision) => fixture.as('maintainer', '/v1/projects/billing/environments/' + slug + '/values', 'PATCH', body, {'if-match': '"' + revision + '"'});
const reader = 'r'.repeat(32);

test('a key with a dot is stored and left out of the inventory, and no value is in it', async () => {
  const env = await fixture.make('Inventory');
  const canary = newCanary();
  assert.equal((await save(env.slug, {set: {DATABASE_URL: canary, 'feature.flag': canary, 'with-hyphen': canary, OTHER: 'x'}}, env.revision)).status, 200);
  const answer = await fixture.as('viewer', '/v1/projects/billing/environments/' + env.slug + '/inventory?scope=web-production');
  assert.equal(answer.status, 200);
  const text = await answer.text();
  assert.equal(text.includes(canary), false);
  const snapshot = JSON.parse(text);
  assert.deepEqual([snapshot.scope, snapshot.complete, snapshot.keys], ['web-production', true, ['DATABASE_URL', 'OTHER']]);
  assert.deepEqual(safeInventory(snapshot).keys, snapshot.keys, 'a publication would accept it as it is');
  assert.equal((await fixture.rows(env.slug)).length, 4, 'the dotted names are stored');
});

test('the scope defaults to the address, a bad one is refused, and a file reader may read it but a caller with no sign-in may not', async () => {
  const env = await fixture.make('Scoped');
  const path = '/v1/projects/billing/environments/' + env.slug + '/inventory';
  assert.equal((await (await fixture.as('consumer', path)).json()).scope, env.slug);
  assert.equal((await fixture.as('consumer', path + '?scope=a%20b')).status, 400);
  assert.equal((await fetch(fixture.app.base + path, {headers: {authorization: 'Bearer ' + reader}})).status, 200);
  assert.equal((await fixture.as(null, path)).status, 401);
  assert.equal((await fixture.as('owner', '/v1/projects/billing/environments/nothing/inventory')).status, 404);
  assert.equal((await fixture.as('owner', path, 'POST', {})).status, 405);
});

test('the variables view and Find show stored names, from the vault, as a viewer and without any value', async () => {
  const env = await fixture.make('Shown');
  const canary = newCanary();
  await fixture.environments.update('billing', env.slug, {targets: ['web/shown-target']}, {kind: 'person', id: 'maintainer', label: 'maintainer'});
  assert.equal((await save(env.slug, {set: {STORED_ONLY_NAME: canary, 'dotted.name': canary}}, env.revision)).status, 200);
  const view = await fixture.as('viewer', '/v1/projects/billing/variables?name=stored_only');
  assert.equal(view.status, 200);
  const text = await view.text();
  assert.equal(text.includes(canary), false);
  const body = JSON.parse(text);
  assert.ok(body.environments.includes(env.slug));
  assert.deepEqual(body.items.map(item => [item.key, item.state, item.cells[env.slug].status, item.cells[env.slug].summary]), [['STORED_ONLY_NAME', 'untracked', 'present', 'Stored']]);
  assert.equal(JSON.parse(await (await fixture.as('viewer', '/v1/projects/billing/variables?name=dotted')).text()).items.length, 0, 'a dotted name is not a variable of any contract');
  const found = await (await fixture.as('maintainer', '/v1/find?q=stored_only')).json();
  assert.deepEqual(found.items.map(item => [item.project.id, item.scan, item.matches.map(match => match.key)]), [['billing', null, ['STORED_ONLY_NAME']]]);
  assert.equal(JSON.stringify(found).includes(canary), false);
  assert.deepEqual((await (await fixture.as('maintainer', '/v1/find?q=dotted')).json()).items, []);
});
