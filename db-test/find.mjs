import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresVisibility} from '../src/server/find.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let visible;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  visible = postgresVisibility(store);
  for (const name of ['owner', 'admin', 'maint', 'viewer', 'outside', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
  const sql = (text, args = []) => db.admin.query(text, args);
  for (const org of ['one', 'two']) {
    await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [org]);
    await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, 'w')", ['w' + org, org]);
    await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'Open')", ['open-' + org, org, 'w' + org]);
    await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name, restricted) VALUES ($1, $2, $3, 'Closed', true)", ['closed-' + org, org, 'w' + org]);
  }
  for (const [org, user, role] of [['one', 'owner', 'owner'], ['one', 'admin', 'administrator'], ['one', 'maint', 'member'], ['one', 'viewer', 'member'], ['one', 'outside', 'member'], ['two', 'maint', 'owner']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [org, user, role]);
  }
  for (const user of ['maint', 'viewer']) {
    await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('wone', 'one', $1, 'viewer')", [user]);
  }
  await sql("INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ('closed-one', 'wone', 'one', 'viewer')");
});
after(() => db.drop());

const ids = async user => (await visible.projects(user)).projects.map(project => project.id);

test('a person sees what opening one project would show, across every organization they belong to', async () => {
  assert.deepEqual(await ids('owner'), ['closed-one', 'open-one']);
  assert.deepEqual(await ids('admin'), ['closed-one', 'open-one']);
  assert.deepEqual(await ids('viewer'), ['closed-one', 'open-one']);
  // A restricted project hides from a member who is not listed; organization two makes this person its owner.
  assert.deepEqual(await ids('maint'), ['open-one', 'closed-two', 'open-two']);
  assert.deepEqual(await ids('outside'), []);
  assert.deepEqual(await ids('stranger'), []);
});

test('the newest report and the newest inventory of each scope are found, in their own project only', async () => {
  const report = revision => ({version: 1, revision, findings: [], checks: []});
  await store.insert('open-one', '11111111-1111-4111-8111-111111111111', report('a'.repeat(40)));
  await new Promise(resolve => setTimeout(resolve, 20));
  await store.insert('open-one', '22222222-2222-4222-8222-222222222222', report('b'.repeat(40)));
  assert.equal((await store.latestScan('open-one')).payload.revision, 'b'.repeat(40));
  assert.equal(await store.latestScan('open-two'), null);
  const byId = await store.scanById('open-one', '11111111-1111-4111-8111-111111111111');
  assert.equal(byId.payload.revision, 'a'.repeat(40), 'an older report is read by its id');
  assert.ok(byId.receivedAt);
  assert.equal(await store.scanById('open-two', '11111111-1111-4111-8111-111111111111'), null, 'another project never answers for it');
  const snapshot = (scope, observedAt, keys) => ({scope, observedAt, complete: true, keys});
  await store.insertInventory('open-one', '33333333-3333-4333-8333-333333333333', snapshot('prod', '2026-12-01T00:00:00.000Z', ['OLD']));
  await store.insertInventory('open-one', '44444444-4444-4444-8444-444444444444', snapshot('prod', '2026-12-02T00:00:00.000Z', ['NEW']));
  await store.insertInventory('open-one', '55555555-5555-4555-8555-555555555555', snapshot('stage', '2026-12-01T00:00:00.000Z', ['X']));
  const latest = await store.latestInventories('open-one');
  assert.deepEqual(latest.map(item => [item.scope, item.keys[0]]), [['prod', 'NEW'], ['stage', 'X']]);
  assert.deepEqual(await store.latestInventories('open-two'), []);
});

test('the database looks for a name in the newest report only, and sends a report only when it has the name', async () => {
  const check = key => ({target: 'web/production', scope: 'web-production', key, status: 'present', evidence: [], observedAt: new Date().toISOString(), binding: {kind: 'inventory', key}});
  await store.insert('closed-one', '66666666-6666-4666-8666-666666666666', {version: 1, revision: 'c'.repeat(40), findings: [], checks: [check('OLD_NAME')]});
  await new Promise(resolve => setTimeout(resolve, 20));
  await store.insert('closed-one', '77777777-7777-4777-8777-777777777777', {version: 1, revision: 'd'.repeat(40), findings: [], checks: [check('Stripe_Key'), check('PORT')]});
  const found = await store.latestScanMentioning('closed-one', 'stripe');
  assert.equal(found.payload.revision, 'd'.repeat(40));
  assert.equal(await store.latestScanMentioning('closed-one', 'old_name'), null, 'a name only an older report had is not found');
  assert.equal(await store.latestScanMentioning('closed-one', 'nothing'), null);
  assert.equal(await store.latestScanMentioning('open-two', 'stripe'), null, 'no report at all');
  assert.equal(await store.latestScanMentioning('closed-one', 'e_k') !== null, true, 'an underscore is a letter here, not a wildcard');
  assert.equal(await store.latestScanMentioning('closed-one', 'e%k'), null, 'and a percent sign matches nothing');
});

test('the truncation notice is true: exactly fifty organizations is not truncated and fifty-one is', async () => {
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql("INSERT INTO envsync_users(id, name, email) VALUES ('many', 'Many Orgs', 'many@example.test')");
  for (let n = 0; n < 50; n += 1) {
    const id = 'bulk' + String(n).padStart(2, '0');
    await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
    await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, 'many', 'owner')", [id]);
  }
  assert.equal((await visible.projects('many')).truncated, false);
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('bulk99', 'bulk99', 'bulk99')");
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('bulk99', 'many', 'owner')");
  assert.equal((await visible.projects('many')).truncated, true);
});
