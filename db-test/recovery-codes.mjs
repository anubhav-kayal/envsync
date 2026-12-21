import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresFactors, recoveryCount} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
let db;
let store;
let factors;
/** A person with a confirmed authenticator, made as the owner role would, with the secret sealed for them. */
async function person() {
  const id = randomUUID();
  await db.admin.query('INSERT INTO envsync_users(id, email, name, has_factor) VALUES ($1, $2, $3, true)', [id, id + '@example.test', 'Ola Owner']);
  await db.admin.query('INSERT INTO envsync_totp(user_id, secret) VALUES ($1, $2)', [id, keyring.seal('x', {purpose: 'totp', scope: id, name: 'secret'})]);
  return id;
}
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  factors = postgresFactors(store, keyring);
});
after(() => db.drop());

test('eight codes in four groups of four, kept only as digests, and a new set replaces the old', async () => {
  const id = await person();
  const first = await factors.recovery.regenerate(id);
  assert.equal(first.length, recoveryCount);
  assert.equal(new Set(first).size, recoveryCount);
  for (const code of first) assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const {rows} = await db.admin.query('SELECT digest FROM envsync_recovery_codes WHERE user_id = $1', [id]);
  assert.equal(rows.length, recoveryCount);
  assert.ok(rows.every(row => /^[0-9a-f]{64}$/.test(row.digest)) && !JSON.stringify(rows).includes(first[0].replaceAll('-', '')));
  const second = await factors.recovery.regenerate(id);
  assert.equal(await factors.recovery.spend(id, first[0]), false, 'an old code stops working');
  assert.equal(await factors.recovery.spend(id, second[0].toLowerCase().replaceAll('-', ' ')), true, 'case, spaces and hyphens do not matter');
  assert.deepEqual(await factors.recovery.remaining(id), {left: 7, low: false});
});

test('a recovery code is spent once under concurrency', async () => {
  const id = await person();
  const [code] = await factors.recovery.regenerate(id);
  const results = await Promise.all(Array.from({length: 10}, () => factors.recovery.spend(id, code)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await factors.recovery.spend(id, code), false);
  const {rows} = await db.admin.query('SELECT count(*)::int AS n FROM envsync_recovery_codes WHERE user_id = $1 AND used_at IS NOT NULL', [id]);
  assert.equal(rows[0].n, 1, 'the spent code is kept, with its time');
});

test('few codes left is said, and a code of another person never works', async () => {
  const [a, b] = [await person(), await person()];
  const codes = await factors.recovery.regenerate(a);
  for (const code of codes.slice(0, 5)) await factors.recovery.spend(a, code);
  assert.deepEqual(await factors.recovery.remaining(a), {left: 3, low: false});
  await factors.recovery.spend(a, codes[5]);
  assert.deepEqual(await factors.recovery.remaining(a), {left: 2, low: true});
  assert.equal(await factors.recovery.spend(b, codes[6]), false);
  assert.deepEqual(await factors.recovery.remaining(b), {left: 0, low: false});
  assert.equal(await factors.recovery.spend(a, 'not a code'), false);
});

test('codes need a second factor, and go when the last factor goes', async () => {
  const none = randomUUID();
  await db.admin.query('INSERT INTO envsync_users(id, email, name) VALUES ($1, $2, $3)', [none, none + '@example.test', 'Ola Owner']);
  assert.equal(await factors.recovery.regenerate(none), null);
  const id = await person();
  await factors.recovery.regenerate(id);
  assert.equal(await factors.totp.remove(id), true);
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_recovery_codes WHERE user_id = $1', [id])).rowCount, 0);
  assert.equal((await db.admin.query('SELECT has_factor FROM envsync_users WHERE id = $1', [id])).rows[0].has_factor, false);
});
