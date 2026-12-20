import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresKeys} from '../src/server/access-keys.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {keyDigest} from '../src/server/tokens.mjs';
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

test('a personal key is listed and revoked by its owner only', async () => {
  const made = await keys.createPersonal('ann', input);
  assert.ok(!(await keys.listPersonal('stranger')).some(item => item.id === made.item.id));
  assert.deepEqual(await keys.revokePersonal('stranger', made.item.id), {decision: 'hide'});
  assert.ok(await keys.find(made.key));
  assert.deepEqual(await keys.revokePersonal('ann', made.item.id), {decision: 'allow'});
  assert.deepEqual(await keys.revokePersonal('ann', made.item.id), {decision: 'allow'}, 'again is not an error');
  assert.deepEqual(await keys.revokePersonal('ann', 'missing'), {decision: 'hide'});
});
