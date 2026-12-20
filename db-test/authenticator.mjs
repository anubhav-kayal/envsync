import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {FactorsUnavailable, postgresFactors} from '../src/server/factors.mjs';
import {prepareKeys} from '../src/server/key-checks.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {hotp, stepAt} from '../src/server/totp.mjs';
import {freshDatabase} from './lib/database.mjs';

const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
let db;
let store;
let clock = 1_700_000_000_000;
let factors;
const user = async () => {
  const id = randomUUID();
  await store.within({'envsync.user': id}, client => client.query('INSERT INTO envsync_users(id, email, name) VALUES ($1, $2, $3)', [id, id + '@example.test', 'Ola Owner']));
  return id;
};
/** The code the person's app would show now, read by the owner role. */
async function codeFor(id, offset = 0) {
  const {rows: [row]} = await db.admin.query('SELECT coalesce(secret, pending) AS sealed, secret IS NULL AS waiting FROM envsync_totp WHERE user_id = $1', [id]);
  return hotp(keyring.open(row.sealed, {purpose: 'totp', scope: id, name: row.waiting ? 'pending' : 'secret'}), stepAt(clock) + offset);
}
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  factors = postgresFactors(store, keyring, () => clock);
});
after(() => db.drop());

test('setup, first code, sign-in codes and removal, with has_factor following along', async () => {
  const id = await user();
  const hasFactor = async () => (await db.admin.query('SELECT has_factor FROM envsync_users WHERE id = $1', [id])).rows[0].has_factor;
  assert.deepEqual(await factors.totp.status(id), {enabled: false, waiting: false});
  assert.equal((await factors.totp.begin(id)).length, 20);
  assert.deepEqual(await factors.totp.status(id), {enabled: false, waiting: true});
  assert.equal(await factors.totp.verify(id, await codeFor(id)), false, 'a waiting setup does not sign anyone in');
  assert.equal(await factors.totp.confirm(id, '000000'), 'wrong');
  assert.equal(await hasFactor(), false);
  assert.equal(await factors.totp.confirm(id, await codeFor(id)), 'done');
  assert.equal(await hasFactor(), true);
  assert.equal(await factors.totp.confirm(id, await codeFor(id)), 'none');
  assert.equal(await factors.totp.begin(id), null, 'a confirmed authenticator is removed before another is set up');
  clock += 30_000;
  assert.equal(await factors.totp.verify(id, await codeFor(id)), true);
  assert.equal(await factors.totp.verify(id, '000000'), false);
  assert.equal(await factors.totp.remove(id), true);
  assert.equal(await hasFactor(), false);
  assert.equal(await factors.totp.verify(id, '123456'), false);
});

test('two parallel requests cannot use one code', async () => {
  const id = await user();
  await factors.totp.begin(id);
  await factors.totp.confirm(id, await codeFor(id));
  clock += 60_000;
  const code = await codeFor(id);
  const results = await Promise.all(Array.from({length: 8}, () => factors.totp.verify(id, code)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await factors.totp.verify(id, code), false, 'and it stays spent');
  assert.equal(await factors.totp.verify(id, await codeFor(id, -1)), false, 'an earlier step is not accepted after a later one');
  clock += 30_000;
  assert.equal(await factors.totp.verify(id, await codeFor(id)), true);
});

test('the first code cannot finish setup twice either', async () => {
  const id = await user();
  await factors.totp.begin(id);
  const code = await codeFor(id);
  const results = await Promise.all([1, 2, 3, 4].map(() => factors.totp.confirm(id, code)));
  assert.deepEqual(results.sort(), ['done', 'none', 'none', 'none']);
});

test('a secret is sealed, belongs to one person, and is invisible to others', async () => {
  const [a, b] = [await user(), await user()];
  const secret = await factors.totp.begin(a);
  await factors.totp.confirm(a, await codeFor(a));
  const {rows} = await db.admin.query('SELECT secret FROM envsync_totp WHERE user_id = $1', [a]);
  assert.ok(!rows[0].secret.includes(secret.toString('base64url')) && /^v1\.k1\./.test(rows[0].secret));
  // The runtime role sees another person's row only under that person's scope.
  const other = await store.within({'envsync.user': b}, client => client.query('SELECT 1 FROM envsync_totp WHERE user_id = $1', [a]));
  assert.equal(other.rowCount, 0);
  // Copied into the other person's row it does not open for them.
  await db.admin.query('INSERT INTO envsync_totp(user_id, secret) VALUES ($1, $2)', [b, rows[0].secret]);
  await assert.rejects(factors.totp.verify(b, '123456'), /cannot be opened/);
});

test('without a key file nothing can be set up, and the server can see that secrets exist', async () => {
  const bare = postgresFactors(store, null);
  assert.equal(bare.available, false);
  await assert.rejects(async () => bare.totp.begin(await user()), FactorsUnavailable);
  await assert.rejects(prepareKeys(store, {path: ''}), /holds sealed secrets/);
});
