import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {isolatedTables, postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin);
  runtime = db.runtime();
});
after(() => db.drop());

test('startup names every missing grant for a role that has none', async () => {
  const text = (await startupProblems(runtime)).join('\n');
  for (const {table} of isolatedTables) assert.ok(text.includes(' ON ' + table + ' TO '), table);
  assert.ok(text.includes(db.roleName));
});

test('migrate with ENVSYNC_RUNTIME_ROLE grants exactly what startup needs', async () => {
  assert.deepEqual(await migrate(db.admin, undefined, {runtimeRole: db.roleName}), []);
  assert.deepEqual(await startupProblems(runtime), []);
  await verifyRestrictedRole(runtime);
  await assert.rejects(runtime.query('DROP TABLE envsync_scans'), {code: '42501'});
  await assert.rejects(runtime.query('INSERT INTO envsync_migrations(version, name) VALUES (99, $1)', ['x']), {code: '42501'});
});

test('a role that owns the tables, or bypasses policies, is refused', async () => {
  await assert.rejects(verifyRestrictedRole(db.admin), /bypasses row isolation/);
});

test('rows are invisible and unwritable outside their project', async () => {
  const store = postgresStore(runtime);
  const id = randomUUID();
  const report = {revision: 'a'.repeat(40)};
  assert.ok(await store.insert('alpha', id, report));
  assert.deepEqual((await store.list('beta')), []);
  assert.equal(await store.get('beta', id), null);
  assert.ok(await store.get('alpha', id));
  const none = await runtime.query('SELECT id FROM envsync_scans');
  assert.equal(none.rowCount, 0, 'an unscoped read sees nothing');
  await assert.rejects(store.within({'envsync.project': 'beta'}, client =>
    client.query('INSERT INTO envsync_scans(project, id, payload) VALUES ($1, $2, $3)', ['alpha', randomUUID(), {}])), {code: '42501'});
});

test('within applies its settings only for the transaction', async () => {
  const store = postgresStore(runtime);
  const seen = await store.within({'envsync.project': 'gamma'}, async client =>
    (await client.query("SELECT current_setting('envsync.project', true) AS p")).rows[0].p);
  assert.equal(seen, 'gamma');
  assert.equal((await runtime.query("SELECT coalesce(current_setting('envsync.project', true), '') AS p")).rows[0].p, '');
  await assert.rejects(store.within({'bad name': 'x'}, async () => {}), /Invalid database setting/);
});

test('policies enforce versions under concurrent edits', async () => {
  const store = postgresStore(runtime);
  const results = await Promise.all([1, 2, 3, 4, 5].map(n => store.updatePolicy('delta', 0, {n})));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await store.getPolicy('delta')).version, 1);
});
