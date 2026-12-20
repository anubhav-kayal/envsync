import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, test} from 'node:test';
import {keyProblems} from '../src/server/key-checks.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const databases = [];
after(() => Promise.all(databases.map(db => db.drop())));
const material = () => randomBytes(32).toString('base64');
const ring = keys => createKeyring(parseKeyFile({active: Object.keys(keys)[0], keys}));

async function restricted() {
  const db = await freshDatabase({role: true});
  databases.push(db);
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  return {db, store: postgresStore(db.runtime())};
}

test('the restricted role records keys, checks them, and cannot change or remove a record', async () => {
  const {db, store} = await restricted();
  const keys = {k1: material()};
  assert.deepEqual(await keyProblems(store, ring(keys)), []);
  assert.deepEqual(await keyProblems(store, ring({...keys, k2: material()})), []);
  const {rows} = await db.admin.query('SELECT key_id FROM envsync_key_checks ORDER BY key_id');
  assert.deepEqual(rows.map(row => row.key_id), ['k1', 'k2']);
  const runtime = db.runtime();
  await assert.rejects(runtime.query("UPDATE envsync_key_checks SET sealed = 'x'"), /permission denied/);
  await assert.rejects(runtime.query('DELETE FROM envsync_key_checks'), /permission denied/);
});

test('a wrong key file is found against a real database', async () => {
  const {store} = await restricted();
  const keys = {k1: material()};
  assert.deepEqual(await keyProblems(store, ring(keys)), []);
  assert.match((await keyProblems(store, ring({k1: material()}))).join(), /not the key this database was set up with/);
});

test('two servers recording the same new key at once agree', async () => {
  const {store} = await restricted();
  const keys = {k1: material()};
  const results = await Promise.all([1, 2, 3, 4].map(() => keyProblems(store, ring(keys))));
  assert.deepEqual(results, [[], [], [], []]);
});
