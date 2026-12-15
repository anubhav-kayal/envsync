import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {policyEvent, publicationEvent} from '../src/server/activity.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {filePrincipal} from '../src/server/principal.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName});
  runtime = db.runtime();
  store = postgresStore(runtime);
});
after(() => db.drop());

const writer = filePrincipal('writer');
const event = (kind, id, detail) => publicationEvent(writer, '203.0.113.1', kind, id, detail);
const rows = project => db.admin.query('SELECT * FROM envsync_activity WHERE project = $1 ORDER BY id', [project]);

test('scans, inventories and deployments each add one activity row naming the credential', async () => {
  const report = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
  const [scan, inventory, deployment] = [randomUUID(), randomUUID(), randomUUID()];
  assert.ok(await store.insert('kinds', scan, report, event('scan', scan, {revision: report.revision})));
  assert.ok(await store.insertInventory('kinds', inventory, {scope: 'x'}, event('inventory', inventory)));
  assert.ok(await store.insertDeployment('kinds', deployment, {occurredAt: 'now'}, event('deployment', deployment)));
  const {rows: found} = await rows('kinds');
  assert.deepEqual(found.map(row => row.action), ['scan.published', 'inventory.published', 'deployment.published']);
  assert.deepEqual(found.map(row => row.subject_id), [scan, inventory, deployment]);
  assert.ok(found.every(row => row.actor_kind === 'file_credential' && row.actor_id === 'writer' && row.address === '203.0.113.1'));
  assert.deepEqual(found[0].detail, {revision: report.revision});
});

test('a retried publication adds no second entry, and a conflicting one adds none either', async () => {
  const id = randomUUID();
  const report = {version: 1, revision: 'b'.repeat(40), findings: [], checks: []};
  assert.ok(await store.insert('retry', id, report, event('scan', id)));
  assert.ok(await store.insert('retry', id, report, event('scan', id)), 'the identical retry still succeeds');
  assert.equal(await store.insert('retry', id, {...report, revision: 'c'.repeat(40)}, event('scan', id)), null);
  assert.equal((await rows('retry')).rowCount, 1);
  const audit = await db.admin.query("SELECT count(*)::int AS n FROM envsync_audit_events WHERE project = 'retry'");
  assert.equal(audit.rows[0].n, 1, 'the existing audit-events endpoint data is unchanged');
});

test('a publication without an event still stores and records nothing', async () => {
  assert.ok(await store.insert('quiet', randomUUID(), {version: 1}));
  assert.equal((await rows('quiet')).rowCount, 0);
});

test('activity commits with the change: a failing activity insert rolls the publication back', async () => {
  await db.admin.query(`REVOKE INSERT ON envsync_activity FROM "${db.roleName}"`);
  try {
    const id = randomUUID();
    await assert.rejects(store.insert('atomic', id, {version: 1}, event('scan', id)), {code: '42501'});
    assert.equal((await db.admin.query("SELECT 1 FROM envsync_scans WHERE project = 'atomic'")).rowCount, 0);
    assert.equal((await db.admin.query("SELECT 1 FROM envsync_audit_events WHERE project = 'atomic'")).rowCount, 0);
  } finally {
    await db.admin.query(`GRANT INSERT ON envsync_activity TO "${db.roleName}"`);
  }
});

test('the runtime role cannot rewrite activity or shorten its retention', async () => {
  const id = randomUUID();
  await store.insert('immutable', id, {version: 1}, event('scan', id));
  await assert.rejects(runtime.query("UPDATE envsync_activity SET actor_label = 'x' WHERE project = 'immutable'"), {code: '42501'});
  await assert.rejects(runtime.query("UPDATE envsync_settings SET value = '1' WHERE key = 'activity_retention_days'"), {code: '42501'});
  await assert.rejects(runtime.query("INSERT INTO envsync_settings(key, value) VALUES ('other', '1')"), {code: '42501'});
  await assert.rejects(runtime.query("DELETE FROM envsync_settings"), {code: '42501'});
  await assert.rejects(runtime.query('TRUNCATE envsync_activity'), {code: '42501'});
  // Without the maintenance scope nothing deletes, and with it only rows already past retention do.
  assert.equal((await runtime.query("DELETE FROM envsync_activity WHERE project = 'immutable'")).rowCount, 0);
  const wiped = await store.within({'envsync.maintenance': 'on'}, client => client.query('DELETE FROM envsync_activity'));
  assert.equal(wiped.rowCount, 0, 'a fresh row is inside the retention period');
  assert.equal((await rows('immutable')).rowCount, 1);
});

test('activity is invisible and unwritable outside its project', async () => {
  const id = randomUUID();
  await store.insert('visible', id, {version: 1}, event('scan', id));
  const none = await runtime.query('SELECT id FROM envsync_activity');
  assert.equal(none.rowCount, 0, 'an unscoped read sees nothing');
  const other = await store.within({'envsync.project': 'elsewhere'}, client => client.query('SELECT id FROM envsync_activity'));
  assert.equal(other.rowCount, 0);
  await assert.rejects(store.within({'envsync.project': 'elsewhere'}, client => client.query(
    "INSERT INTO envsync_activity(project, actor_kind, actor_id, actor_label, action, subject_kind, subject_id) VALUES ('visible', 'a', 'b', 'c', 'd', 'e', 'f')")), {code: '42501'});
});

test('a policy edit and its activity row commit together', async () => {
  const edit = version => policyEvent(filePrincipal('maintainer'), null, 'edited', version, ['mode']);
  assert.deepEqual(await store.updatePolicy('edited', 0, {mode: 'blocking'}, edit(0)), {version: 1, policy: {mode: 'blocking'}});
  assert.deepEqual(await store.updatePolicy('edited', 1, {}, edit(1)), {version: 2, policy: {}});
  const {rows: found} = await rows('edited');
  assert.deepEqual(found.map(row => row.detail), [{from: 0, to: 1, changed: ['mode']}, {from: 1, to: 2, changed: ['mode']}]);
  assert.ok(found.every(row => row.action === 'policy.updated' && row.actor_id === 'maintainer' && row.subject_id === 'edited'));
  // A stale edit changes nothing and records nothing.
  assert.equal(await store.updatePolicy('edited', 1, {mode: 'x'}, edit(1)), null);
  assert.equal((await rows('edited')).rowCount, 2);
  // If the activity row cannot be written the policy edit is rolled back with it.
  await db.admin.query(`REVOKE INSERT ON envsync_activity FROM "${db.roleName}"`);
  try {
    await assert.rejects(store.updatePolicy('edited', 2, {mode: 'late'}, edit(2)), {code: '42501'});
  } finally {
    await db.admin.query(`GRANT INSERT ON envsync_activity TO "${db.roleName}"`);
  }
  assert.deepEqual(await store.getPolicy('edited'), {version: 2, policy: {}});
});

test('concurrent policy edits record exactly one activity row for the winner', async () => {
  const results = await Promise.all([1, 2, 3, 4].map(n =>
    store.updatePolicy('raced', 0, {n}, policyEvent(filePrincipal('maintainer'), null, 'raced', 0, ['n']))));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await rows('raced')).rowCount, 1);
});

test('the activity listing pages newest first and filters by action, actor and time', async () => {
  const ids = [];
  for (let n = 0; n < 5; n++) {
    ids.push(randomUUID());
    await store.insert('paged', ids[n], {version: 1, n}, event('scan', ids[n]));
  }
  await store.updatePolicy('paged', 0, {mode: 'blocking'}, policyEvent(filePrincipal('maintainer'), null, 'paged', 0, ['mode']));
  const none = {before: null, action: null, actorKind: null, since: null, until: null};
  const first = await store.activity('paged', {...none, limit: 4});
  assert.deepEqual(first.items.map(row => row.action), ['policy.updated', 'scan.published', 'scan.published', 'scan.published']);
  assert.deepEqual(first.items.slice(1).map(row => row.subjectId), [ids[4], ids[3], ids[2]]);
  assert.equal(first.next, String(first.items[3].id));
  const second = await store.activity('paged', {...none, limit: 4, before: first.next});
  assert.deepEqual(second.items.map(row => row.subjectId), [ids[1], ids[0]]);
  assert.equal(second.next, null);
  const policies = await store.activity('paged', {...none, limit: 10, action: 'policy.updated'});
  assert.equal(policies.items.length, 1);
  assert.equal((await store.activity('paged', {...none, limit: 10, actorKind: 'oidc'})).items.length, 0);
  assert.equal((await store.activity('paged', {...none, limit: 10, since: '2999-01-01T00:00:00.000Z'})).items.length, 0);
  assert.equal((await store.activity('paged', {...none, limit: 10, until: '2000-01-01T00:00:00.000Z'})).items.length, 0);
  assert.equal((await store.activity('paged', {...none, limit: 10, since: '2000-01-01T00:00:00.000Z'})).items.length, 6);
  assert.equal((await store.activity('nobody', {...none, limit: 10})).items.length, 0, 'another project sees none of it');
});
