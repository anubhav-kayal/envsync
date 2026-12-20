import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {keyProblems, prepareKeys, sealedSources} from '../src/server/key-checks.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {ConfigError} from '../src/server/migrations.mjs';

const material = () => randomBytes(32).toString('base64');
const ring = keys => createKeyring(parseKeyFile({active: Object.keys(keys)[0], keys}));

/** A store whose one table holds key checks and whose sealed-data tables are whatever `sealed` says. */
function fakeStore(sealed = []) {
  const checks = new Map();
  const store = {
    checks,
    within: async (settings, work) => work({
      async query(sql, args = []) {
        if (sql.startsWith('SELECT key_id')) return {rows: [...checks].map(([id, text]) => ({id, sealed: text}))};
        if (sql.startsWith('INSERT INTO envsync_key_checks')) {
          if (!checks.has(args[0])) checks.set(args[0], args[1]);
          return {rowCount: 1, rows: []};
        }
        const table = /FROM (\w+)/.exec(sql)?.[1];
        assert.equal(settings['envsync.startup'], 'on', 'the existence check names its scope');
        return {rowCount: sealed.includes(table) ? 1 : 0, rows: []};
      },
    }),
  };
  return store;
}

test('every key in the file is recorded the first time, and the same file passes afterwards', async () => {
  const keys = {k1: material(), k2: material()};
  const store = fakeStore();
  assert.deepEqual(await keyProblems(store, ring(keys)), []);
  assert.deepEqual([...store.checks.keys()].sort(), ['k1', 'k2']);
  assert.deepEqual(await keyProblems(store, ring(keys)), []);
});

test('a key of the same name with other bytes is refused, and so is a file that lost a recorded key', async () => {
  const keys = {k1: material(), k2: material()};
  const store = fakeStore();
  await keyProblems(store, ring(keys));
  const swapped = await keyProblems(store, ring({k1: material(), k2: keys.k2}));
  assert.equal(swapped.length, 1);
  assert.match(swapped[0], /key named k1 .* is not the key this database was set up with/);
  const lost = await keyProblems(store, ring({k2: keys.k2}));
  assert.match(lost.join(), /no key named k1/);
  assert.ok(!swapped.concat(lost).join().includes(keys.k1), 'no key text is printed');
});

test('a refused file records nothing, so the right file still works afterwards', async () => {
  const keys = {k1: material()};
  const store = fakeStore();
  await keyProblems(store, ring(keys));
  assert.equal((await keyProblems(store, ring({k1: material(), k3: material()}))).length, 1);
  assert.deepEqual([...store.checks.keys()], ['k1']);
  assert.deepEqual(await keyProblems(store, ring(keys)), []);
});

test('accounts start without a key file unless something is sealed or the vault is on', async () => {
  assert.equal(await prepareKeys(fakeStore(), {path: ''}), null);
  assert.equal(await prepareKeys(fakeStore(), {path: '   '}), null);
  await assert.rejects(prepareKeys(fakeStore(), {path: '', vault: true}), /vault cannot run without a key file/);
  sealedSources.push({table: 'envsync_test_sealed'});
  try {
    await assert.rejects(prepareKeys(fakeStore(['envsync_test_sealed']), {path: ''}), error => error instanceof ConfigError && /holds sealed secrets/.test(error.message));
    const store = fakeStore(['envsync_test_sealed']);
    assert.match((await keyProblems(store, ring({k1: material()}))).join(), /no record of which key sealed it/);
  } finally {
    sealedSources.pop();
  }
});

test('a wrong key file stops startup and the right one starts it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'envsync-startup-'));
  try {
    const keys = {k1: material()};
    const path = join(folder, 'keys.json');
    const store = fakeStore();
    await writeFile(path, JSON.stringify({active: 'k1', keys}));
    assert.equal((await prepareKeys(store, {path}))?.activeId, 'k1');
    await writeFile(path, JSON.stringify({active: 'k1', keys: {k1: material()}}));
    await assert.rejects(prepareKeys(store, {path}), /not the key this database was set up with/);
    await writeFile(path, 'not json');
    await assert.rejects(prepareKeys(store, {path}), /not valid JSON/);
    await writeFile(path, JSON.stringify({active: 'k1', keys}));
    assert.equal((await prepareKeys(store, {path}))?.activeId, 'k1');
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
});

test('a stored authenticator secret means the key file is needed to start', async () => {
  await assert.rejects(prepareKeys(fakeStore(['envsync_totp']), {path: ''}), /holds sealed secrets/);
  assert.equal(await prepareKeys(fakeStore(), {path: ''}), null);
});
