import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {after, before, test} from 'node:test';
import {grantStatements, migrate, migrations} from '../src/server/migrations.mjs';
import {isolatedTables, postgresStore as currentStore} from '../src/server/store.mjs';
import {requireIsolation, startupProblems} from '../src/server/startup.mjs';
import {freshDatabase} from './lib/database.mjs';
import {absent, checkout, deployed, hasCommit, preProject} from './lib/old-version.mjs';

// The rehearsal of an upgrade from the version before projects, and of going back. The old version is the whole src tree of a
// pinned commit (db-test/lib/old-version.mjs), so its schema and queries are exactly what ran there. Where the commit is missing
// the tests are skipped, except in CI, where a missing commit fails.
test('the commits the rehearsals upgrade from are present in CI', {skip: !process.env.CI && 'only checked in CI'}, () => {
  for (const ref of [preProject, deployed]) assert.ok(hasCommit(ref), ref + ' is missing: fetch the full history');
});
const skip = absent(preProject);

let directory;
let main;
let old;
let db;
let scanId;
const synthetic = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
before(async () => {
  if (skip) return;
  old = await checkout(preProject);
  directory = old.folder;
  main = old.store;
  db = await freshDatabase({role: true});
});
after(async () => {
  if (directory) rmSync(directory, {recursive: true, force: true});
  await db?.drop();
});

/** The tables of the database that the pre-project version did not make. */
const addedTables = async () => (await db.admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'envsync_%' AND tablename <> 'envsync_migrations'`)).rows
  .map(row => row.tablename).filter(name => !oldTables.has(name));
const oldTables = new Set(['envsync_scans', 'envsync_audit_events', 'envsync_policies', 'envsync_inventory', 'envsync_deployments']);

test('a database made by the pre-project version takes every migration, keeps what it held, and passes the accounts and vault checks', {skip}, async () => {
  await db.admin.query(main.schema + main.isolation);
  for (const entry of isolatedTables.filter(item => oldTables.has(item.table))) await db.admin.query(`GRANT ${entry.privileges.join(', ')} ON ${entry.table} TO "${db.roleName}"`);
  await db.admin.query(`GRANT USAGE ON SCHEMA public TO "${db.roleName}"`);
  scanId = '24a5fb33-3666-4d73-8dd1-81f5e46e30e8';
  const oldStore = main.postgresStore(db.runtime());
  assert.ok(await oldStore.insert('billing', scanId, synthetic));
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE tablename LIKE 'envsync_%'")).rows[0].n, 5, 'main made five tables and no migration table');
  const applied = await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true});
  assert.deepEqual(applied, migrations.map(step => step.version));
  assert.equal(applied.at(-1), migrations.at(-1)?.version);
  assert.deepEqual(await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true}), [], 'a second run applies nothing');
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_scans')).rows[0].n, 1);
  assert.deepEqual(await startupProblems(db.runtime(), undefined, {accounts: true, vault: true}), []);
  await requireIsolation(db.runtime(), {accounts: true, vault: true});
});

test('the pre-project code still reads and writes the upgraded database, so going back to it loses nothing', {skip}, async () => {
  const oldStore = main.postgresStore(db.runtime());
  assert.deepEqual((await oldStore.list('billing')).map(item => item.id), [scanId]);
  assert.deepEqual(await oldStore.get('billing', scanId), synthetic);
  const second = '34a5fb33-3666-4d73-8dd1-81f5e46e30e8';
  assert.ok(await oldStore.insert('billing', second, {...synthetic, revision: 'b'.repeat(40)}));
  assert.equal((await currentStore(db.runtime()).list('billing')).length, 2, 'the current code sees what main wrote');
});

test('the added tables can be removed and the numbers forgotten, and the upgrade then runs again over the same data', {skip}, async () => {
  const added = await addedTables();
  assert.ok(added.length >= 20, 'the upgrade added the limits, activity, accounts, access, vault and handoff tables: ' + added.length);
  assert.ok(added.includes('envsync_handoffs') && added.includes('envsync_values'));
  await db.admin.query(added.map(name => `DROP TABLE ${name} CASCADE;`).join('\n'));
  await db.admin.query('DELETE FROM envsync_migrations WHERE version > 1');
  assert.deepEqual(await addedTables(), []);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_scans')).rows[0].n, 2, 'the data of main stayed through the removal');
  const again = await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true});
  assert.deepEqual(again, migrations.filter(step => step.version > 1).map(step => step.version));
  assert.deepEqual(await startupProblems(db.runtime(), undefined, {accounts: true, vault: true}), []);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_scans')).rows[0].n, 2);
  assert.ok(grantStatements(db.roleName, {accounts: true, vault: true}).length > 20);
});
