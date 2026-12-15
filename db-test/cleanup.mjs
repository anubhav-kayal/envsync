import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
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

const count = async (table, project) => (await db.admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE project = $1`, [project])).rows[0].n;
async function plant(project, days) {
  const at = `now() - interval '${days} days'`;
  await db.admin.query(`INSERT INTO envsync_scans(project, id, received_at, payload) VALUES ($1, $2, ${at}, '{}')`, [project, randomUUID()]);
  await db.admin.query(`INSERT INTO envsync_inventory(project, id, received_at, payload) VALUES ($1, $2, ${at}, '{}')`, [project, randomUUID()]);
  await db.admin.query(`INSERT INTO envsync_deployments(project, id, received_at, payload) VALUES ($1, $2, ${at}, '{}')`, [project, randomUUID()]);
  await db.admin.query(`INSERT INTO envsync_activity(project, occurred_at, actor_kind, actor_id, actor_label, action, subject_kind, subject_id)
    VALUES ($1, ${at}, 'file_credential', 'writer', 'w', 'x.y', 'k', $2)`, [project, randomUUID()]);
}

test('cleanup covers projects no file lists and keeps everything inside its retention', async () => {
  // These project names appear in no projects file: only a database-wide job can reach them.
  for (const project of ['made-in-dashboard-a', 'made-in-dashboard-b']) {
    for (const days of [0, 40, 100, 500]) await plant(project, days);
  }
  const removed = await store.cleanup();
  for (const project of ['made-in-dashboard-a', 'made-in-dashboard-b']) {
    assert.equal(await count('envsync_scans', project), 1, 'scans older than 30 days are gone');
    assert.equal(await count('envsync_inventory', project), 2, 'inventories older than 90 days are gone');
    assert.equal(await count('envsync_deployments', project), 2);
    assert.equal(await count('envsync_activity', project), 3, 'activity older than the 365 day default is gone');
  }
  assert.deepEqual(removed, {envsync_scans: 6, envsync_inventory: 4, envsync_deployments: 4, envsync_activity: 2});
  assert.deepEqual(await store.cleanup(), {envsync_scans: 0, envsync_inventory: 0, envsync_deployments: 0, envsync_activity: 0});
});

test('the owner can shorten activity retention and cleanup follows it', async () => {
  await db.admin.query("UPDATE envsync_settings SET value = '30' WHERE key = 'activity_retention_days'");
  try {
    await store.cleanup();
    assert.equal(await count('envsync_activity', 'made-in-dashboard-a'), 1, 'only the fresh row remains');
  } finally {
    await db.admin.query("UPDATE envsync_settings SET value = '365' WHERE key = 'activity_retention_days'");
  }
});

test('the maintenance scope opens only rows already past expiry', async () => {
  await plant('guarded', 0);
  await plant('guarded', 400);
  const seen = await store.within({'envsync.maintenance': 'on'}, async client => ({
    scans: (await client.query('SELECT 1 FROM envsync_scans WHERE project = $1', ['guarded'])).rowCount,
    activity: (await client.query('SELECT 1 FROM envsync_activity WHERE project = $1', ['guarded'])).rowCount,
  }));
  assert.deepEqual(seen, {scans: 1, activity: 1}, 'only the 400 day old rows are visible, not the fresh ones');
  const wide = await store.within({'envsync.maintenance': 'on'}, client => client.query("DELETE FROM envsync_scans WHERE project = 'guarded'"));
  assert.equal(wide.rowCount, 1, 'a delete that asks for everything removes only what is past the cutoff');
  assert.equal(await count('envsync_scans', 'guarded'), 1);
  assert.equal((await runtime.query("DELETE FROM envsync_scans WHERE project = 'guarded'")).rowCount, 0, 'no scope, no delete');
  assert.equal((await runtime.query('SELECT 1 FROM envsync_scans')).rowCount, 0, 'no scope, no read');
});

test('a server cannot shorten the cutoff itself', async () => {
  await assert.rejects(runtime.query("UPDATE envsync_settings SET value = '0' WHERE key = 'activity_retention_days'"), {code: '42501'});
  await plant('narrow', 0);
  const wide = await store.within({'envsync.maintenance': 'on'}, client =>
    client.query("DELETE FROM envsync_activity WHERE project = 'narrow' AND occurred_at > now() - interval '1 day'"));
  assert.equal(wide.rowCount, 0, 'a delete that targets fresh rows removes nothing');
  assert.equal(await count('envsync_activity', 'narrow'), 1);
});

test('a large backlog is removed in batches under a short statement timeout', async () => {
  await db.admin.query(`INSERT INTO envsync_scans(project, id, received_at, payload)
    SELECT 'backlog-' || (n % 20), gen_random_uuid(), now() - interval '60 days', jsonb_build_object('pad', repeat('x', 4000))
    FROM generate_series(1, 30000) n`);
  await db.admin.query(`INSERT INTO envsync_inventory(project, id, received_at, payload)
    VALUES ('backlog-0', gen_random_uuid(), now() - interval '200 days', '{}')`);
  await db.admin.query(`INSERT INTO envsync_activity(project, occurred_at, actor_kind, actor_id, actor_label, action, subject_kind, subject_id)
    VALUES ('backlog-0', now() - interval '800 days', 'file_credential', 'writer', 'w', 'x.y', 'k', 'backlog')`);
  const tight = postgresStore(db.runtime({statement_timeout: 400}));
  const removed = await tight.cleanup({batch: 500});
  assert.equal(removed.envsync_scans, 30000);
  assert.ok(removed.envsync_inventory >= 1 && removed.envsync_activity >= 1);
  assert.equal(await count('envsync_inventory', 'backlog-0'), 0);
  assert.equal(await count('envsync_activity', 'backlog-0'), 0);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_scans WHERE project LIKE 'backlog-%'")).rows[0].n, 0);
});

test('one table failing does not stop the others, and the error is reported at the end', async () => {
  await plant('partial', 400);
  const lock = await db.admin.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE envsync_scans IN ACCESS EXCLUSIVE MODE');
    const tight = postgresStore(db.runtime({statement_timeout: 300}));
    await assert.rejects(tight.cleanup(), error => {
      assert.deepEqual(/** @type {any} */ (error).removed, {envsync_scans: 0, envsync_inventory: 1, envsync_deployments: 1, envsync_activity: 1});
      return true;
    });
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  assert.equal(await count('envsync_inventory', 'partial'), 0);
  assert.equal(await count('envsync_activity', 'partial'), 0);
  assert.equal(await count('envsync_scans', 'partial'), 1, 'the locked table is retried next run');
});
