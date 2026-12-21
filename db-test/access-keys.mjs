import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresKeys, revokeKeysMadeBy} from '../src/server/access-keys.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {keyDigest, keyLimit} from '../src/server/tokens.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
let keys;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  runtime = db.runtime();
  store = postgresStore(runtime);
  keys = postgresKeys(store);
  for (const name of ['owner', 'maker', 'ann', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
  await db.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('org', 'org', 'Org')");
  for (const [user, role] of [['owner', 'owner'], ['maker', 'member'], ['ann', 'member']]) {
    await db.admin.query('INSERT INTO envsync_members(organization_id, user_id, role) VALUES (\'org\', $1, $2)', [user, role]);
  }
  await db.admin.query("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w', 'org', 'payments')");
  await db.admin.query("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('w', 'org', 'maker', 'maintainer'), ('w', 'org', 'ann', 'viewer')");
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('billing', 'org', 'w', 'Billing'), ('other', 'org', 'w', 'Other')");
});
after(() => db.drop());

const sql = (text, args = []) => db.admin.query(text, args).then(result => result.rows);
const input = {name: 'CI', permissions: ['reports:write'], expiresAt: null};

test('the restricted role passes the startup and isolation checks with the key table', async () => {
  await verifyRestrictedRole(runtime, {accounts: true});
  assert.deepEqual(await startupProblems(runtime, undefined, {accounts: true}), []);
  assert.equal((await runtime.query('SELECT 1 FROM envsync_tokens')).rowCount, 0, 'no scope opens nothing');
});

test('the key is shown once and stored as a digest', async () => {
  const made = await keys.createPersonal('ann', input);
  assert.match(made.key, /^esk1_[A-Za-z0-9_-]{43}$/);
  const [row] = await sql('SELECT * FROM envsync_tokens WHERE id = $1', [made.item.id]);
  assert.equal(row.digest, keyDigest(made.key));
  assert.equal(row.hint, made.key.slice(0, 9));
  assert.ok(!JSON.stringify(row).includes(made.key.slice(5)), 'no column holds the key');
  assert.ok(!JSON.stringify(await keys.listPersonal('ann')).includes(made.key.slice(9)));
  assert.equal(JSON.stringify(made.item).includes(made.key), false);
});

test('a key is found while live, and stops at once when revoked or expired', async () => {
  const made = await keys.createPersonal('stranger', input);
  assert.deepEqual((await keys.find(made.key)).permissions, ['reports:write']);
  assert.equal((await keys.find(made.key)).userId, 'stranger');
  await keys.revokePersonal('stranger', made.item.id);
  assert.equal(await keys.find(made.key), null, 'revoked');
  const soon = await keys.createPersonal('stranger', input);
  await sql("UPDATE envsync_tokens SET expires_at = now() - interval '1 second' WHERE id = $1", [soon.item.id]);
  assert.equal(await keys.find(soon.key), null, 'expired');
  assert.equal(await keys.find('esk1_' + 'A'.repeat(43)), null, 'unknown');
  assert.equal(await keys.find('nonsense'), null);
  const states = (await keys.listPersonal('stranger')).map(item => item.state).sort();
  assert.deepEqual(states, ['expired', 'revoked']);
});

test('use is noted, but at most once a minute', async () => {
  const made = await keys.createPersonal('owner', input);
  assert.equal((await sql('SELECT last_used_at FROM envsync_tokens WHERE id = $1', [made.item.id]))[0].last_used_at, null);
  await keys.find(made.key);
  const [{last_used_at: first}] = await sql('SELECT last_used_at FROM envsync_tokens WHERE id = $1', [made.item.id]);
  assert.ok(first);
  await keys.find(made.key);
  assert.deepEqual((await sql('SELECT last_used_at FROM envsync_tokens WHERE id = $1', [made.item.id]))[0].last_used_at, first);
});

test('parallel creation cannot pass the limit of 25, for a person or for a project', async () => {
  assert.equal(keyLimit, 25);
  const person = await Promise.all(Array.from({length: 40}, () => keys.createPersonal('maker', input)));
  assert.equal(person.filter(result => result.item).length, 25);
  assert.equal(person.filter(result => result.problem === 'limit').length, 15);
  const service = await Promise.all(Array.from({length: 40}, () => keys.createService('maker', 'billing', input)));
  assert.equal(service.filter(result => result.item).length, 25);
  assert.equal((await sql("SELECT count(*)::int AS n FROM envsync_tokens WHERE project_id = 'billing'"))[0].n, 25);
  // A revoked key frees its place.
  await keys.revokePersonal('maker', person.find(result => result.item).item.id);
  assert.ok((await keys.createPersonal('maker', input)).item);
});

test('a personal key is listed and revoked by its owner only', async () => {
  const made = await keys.createPersonal('ann', input);
  assert.ok(!(await keys.listPersonal('stranger')).some(item => item.id === made.item.id));
  assert.deepEqual(await keys.revokePersonal('stranger', made.item.id), {decision: 'hide'});
  assert.ok(await keys.find(made.key));
  assert.deepEqual(await keys.revokePersonal('ann', made.item.id), {decision: 'allow'});
  assert.deepEqual(await keys.revokePersonal('ann', made.item.id), {decision: 'allow'}, 'again is not an error');
  assert.deepEqual(await keys.revokePersonal('ann', 'missing'), {decision: 'hide'});
});

test('service keys belong to a project; maintainers and above manage them, others see nothing or are refused', async () => {
  const made = await keys.createService('owner', 'other', {...input, name: 'Deploy'}, '203.0.113.9');
  assert.equal(made.item.project, 'other');
  const {rows: entries} = await db.admin.query("SELECT address FROM envsync_activity WHERE action = 'key.created' AND detail->>'key' = $1", [made.item.id]);
  assert.deepEqual(entries.map(row => row.address), ['203.0.113.9'], 'the activity entry records where the key was made from');
  assert.equal((await keys.find(made.key)).project, 'other');
  assert.equal((await keys.find(made.key)).userId, null);
  assert.deepEqual((await keys.listService('owner', 'other')).items.map(item => item.name), ['Deploy']);
  assert.deepEqual(await keys.listService('ann', 'other'), {decision: 'forbid'});
  assert.deepEqual(await keys.createService('ann', 'other', input), {decision: 'forbid'});
  assert.deepEqual(await keys.listService('stranger', 'other'), {decision: 'hide'});
  assert.deepEqual(await keys.revokeService('maker', 'billing', made.item.id), {decision: 'hide'}, 'a key of another project');
  assert.ok(await keys.find(made.key));
  assert.deepEqual(await keys.revokeService('maker', 'other', made.item.id), {decision: 'allow'});
  assert.equal(await keys.find(made.key), null);
  const actions = await sql("SELECT action, actor_kind, detail FROM envsync_activity WHERE project = 'other' AND action LIKE 'key.%' ORDER BY id");
  assert.deepEqual(actions.map(row => row.action), ['key.created', 'key.revoked']);
  assert.ok(!JSON.stringify(actions).includes(made.key.slice(5)), 'activity never holds a key');
});

test('removing a person lists their service keys, and can revoke them with the removal', async () => {
  const mine = await keys.createService('maker', 'other', {...input, name: 'Mine'});
  const listed = await keys.madeBy('owner', 'org', 'maker');
  assert.ok(listed.items.some(item => item.id === mine.item.id));
  assert.ok(listed.items.every(item => item.kind === 'service' && item.state === 'active'));
  assert.deepEqual(await keys.madeBy('ann', 'org', 'maker'), {decision: 'forbid'});
  assert.deepEqual(await keys.madeBy('stranger', 'org', 'maker'), {decision: 'hide'});
  assert.deepEqual((await keys.madeBy('owner', 'org', 'ann')).items, []);
  const count = await store.within({'envsync.user': 'owner', 'envsync.organization': 'org'}, client => revokeKeysMadeBy(client, 'org', 'maker', {kind: 'person', id: 'owner', label: 'Owner'}));
  assert.ok(count >= 1);
  const labelled = await sql("SELECT subject_label FROM envsync_activity WHERE project = 'other' AND action = 'key.revoked' AND detail->>'reason' = 'maker removed'");
  assert.deepEqual(labelled.map(row => row.subject_label), ['Other'], 'the project name, not its id');
  assert.equal(await keys.find(mine.key), null);
  assert.deepEqual((await keys.madeBy('owner', 'org', 'maker')).items, []);
});

test('a key row is opened only by its digest, its owner or its organization, and deleting a project or person removes keys', async () => {
  const made = await keys.createPersonal('ann', input);
  const seen = scope => store.within(scope, client => client.query('SELECT id FROM envsync_tokens WHERE id = $1', [made.item.id])).then(result => result.rowCount);
  assert.equal(await seen({'envsync.user': 'stranger'}), 0);
  assert.equal(await seen({'envsync.organization': 'org'}), 0, 'personal keys belong to no organization');
  assert.equal(await seen({'envsync.credential': 'wrong'}), 0);
  assert.equal(await seen({'envsync.user': 'ann'}), 1);
  assert.equal(await seen({'envsync.credential': keyDigest(made.key)}), 1);
  await assert.rejects(store.within({'envsync.user': 'stranger'}, client => client.query(
    "INSERT INTO envsync_tokens(id, digest, hint, name, kind, user_id, created_by, permissions) VALUES ('x', 'x', 'x', 'x', 'personal', 'ann', 'ann', '{reports:read}')")), {code: '42501'});
  const service = await keys.createService('owner', 'billing', input);
  await sql("DELETE FROM envsync_projects WHERE id = 'billing'");
  assert.equal(await keys.find(service.key), null, 'a deleted project takes its keys');
  await sql("DELETE FROM envsync_users WHERE id = 'ann'");
  assert.equal(await keys.find(made.key), null, 'a deleted person takes their keys');
});
