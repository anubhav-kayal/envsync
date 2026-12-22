import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate, migrations} from '../src/server/migrations.mjs';
import {schema} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const databases = [];
async function database(options) {
  const db = await freshDatabase(options);
  databases.push(db);
  return db;
}
after(() => Promise.all(databases.map(db => db.drop())));

test('a fresh database gets every table and a second run applies nothing', async () => {
  const db = await database();
  assert.deepEqual(await migrate(db.admin), migrations.map(step => step.version));
  const {rows} = await db.admin.query("SELECT count(*)::int AS n FROM pg_policies WHERE tablename LIKE 'envsync_%'");
  // Five project policies, three on activity (read, add, expire) and a read and delete pair on each of three tables for cleanup,
  // plus 17 for the people and session tables of migration 6 (users 3, identities 3, credentials 4, sessions 4, challenges 3)
  // and 27 for migration 8 (six directory tables with four each, and three for seeded projects).
  // and two for the organizations the projects file made (migration 12), after three for invitations (11),
  // and three for access keys (migration 13: read, add, change), and four for authenticator secrets (migration 15) and four for recovery codes (16) and four for passkeys (18), and twelve for the three tables of the vault (20), and four for handoffs (21), and two for the tombstones of deleted projects (23).
  assert.equal(rows[0].n, 96);
  assert.deepEqual(await migrate(db.admin), []);
});

test('an existing database adopts migration one without data loss', async () => {
  const db = await database();
  await db.admin.query(schema);
  const id = '11111111-1111-4111-8111-111111111111';
  await db.admin.query("INSERT INTO envsync_scans(project, id, payload) VALUES ('billing', $1, '{\"revision\":\"x\"}')", [id]);
  assert.deepEqual(await migrate(db.admin), migrations.map(step => step.version));
  const {rows} = await db.admin.query('SELECT id, payload FROM envsync_scans');
  assert.deepEqual(rows, [{id, payload: {revision: 'x'}}]);
  assert.deepEqual((await db.admin.query('SELECT version FROM envsync_migrations ORDER BY version')).rows,
    migrations.map(step => ({version: step.version})));
});

test('two migrate runs at once apply each step once', async () => {
  const db = await database();
  const results = await Promise.all([1, 2, 3, 4].map(() => migrate(db.admin)));
  assert.equal(results.flat().length, migrations.length);
  assert.deepEqual((await db.admin.query('SELECT version FROM envsync_migrations ORDER BY version')).rows.map(row => row.version),
    migrations.map(step => step.version));
});

test('a failing step rolls back, records nothing, and releases the lock', async () => {
  const db = await database();
  const steps = [...migrations, {version: migrations.length + 1, name: 'broken', sql: 'CREATE TABLE envsync_half(x int); SELECT 1/0;'}];
  await assert.rejects(migrate(db.admin, steps), /division by zero/);
  assert.equal((await db.admin.query("SELECT to_regclass('envsync_half') AS t")).rows[0].t, null);
  assert.deepEqual((await db.admin.query('SELECT version FROM envsync_migrations ORDER BY version')).rows,
    migrations.map(step => ({version: step.version})));
  assert.deepEqual(await migrate(db.admin, migrations), []);
});
