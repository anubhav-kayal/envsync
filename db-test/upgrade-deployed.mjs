import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {after, before, test} from 'node:test';
import {migrate, migrations} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {freshDatabase} from './lib/database.mjs';
import {absent, checkout, deployed} from './lib/old-version.mjs';

// The upgrade that real deployments do: the deployed version (migrations up to 20) to this one (21 adds handoffs), and the way back.
const skip = absent(deployed);
const options = {accounts: true, vault: true};
let old;
let db;
const scanId = '24a5fb33-3666-4d73-8dd1-81f5e46e30e8';
const synthetic = {version: 1, revision: 'a'.repeat(40), findings: [], checks: []};
before(async () => {
  if (skip) return;
  old = await checkout(deployed);
  db = await freshDatabase({role: true});
});
after(async () => {
  if (old) rmSync(old.folder, {recursive: true, force: true});
  await db?.drop();
});

test('a database at the deployed version takes only the newer migrations, and keeps its data', {skip}, async () => {
  const before20 = await old.migrations.migrate(db.admin, old.migrations.migrations, {runtimeRole: db.roleName, ...options});
  assert.equal(before20.at(-1), 20);
  assert.ok(await old.store.postgresStore(db.runtime()).insert('billing', scanId, synthetic));
  assert.deepEqual(await old.startup.startupProblems(db.runtime(), old.migrations.migrations, options), []);
  const applied = await migrate(db.admin, undefined, {runtimeRole: db.roleName, ...options});
  assert.deepEqual(applied, migrations.filter(step => step.version > 20).map(step => step.version));
  assert.ok(applied.includes(21));
  assert.deepEqual(await startupProblems(db.runtime(), undefined, options), []);
});

test('the deployed code still runs on the upgraded database, and the handoff table and migration can be removed to go back', {skip}, async () => {
  const oldStore = old.store.postgresStore(db.runtime());
  assert.deepEqual((await oldStore.list('billing')).map(item => item.id), [scanId]);
  assert.ok(await oldStore.insert('billing', '34a5fb33-3666-4d73-8dd1-81f5e46e30e8', {...synthetic, revision: 'b'.repeat(40)}));
  assert.deepEqual(await old.startup.startupProblems(db.runtime(), old.migrations.migrations, options), [], 'the deployed checks accept the upgraded database');
  await db.admin.query('DROP TABLE envsync_handoffs CASCADE');
  await db.admin.query('DELETE FROM envsync_migrations WHERE version > 20');
  assert.deepEqual(await old.startup.startupProblems(db.runtime(), old.migrations.migrations, options), []);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_scans')).rows[0].n, 2);
  const again = await migrate(db.admin, undefined, {runtimeRole: db.roleName, ...options});
  assert.deepEqual(again, migrations.filter(step => step.version > 20).map(step => step.version));
});
