import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {runOperator} from '../src/server/operator.mjs';
import {rekey} from '../src/server/rekey.mjs';
import {postgresValues, readValuesInput, sealContext} from '../src/server/values.mjs';
import {actor, vaultFixture} from './lib/vault-fixture.mjs';

const key = () => randomBytes(32).toString('base64');
const [k1, k2, k3] = [key(), key(), key()];
const ring = (active, ...ids) => createKeyring(parseKeyFile({active, keys: Object.fromEntries(ids.map(id => [id, {k1, k2, k3}[id]]))}));
const oldRing = ring('k1', 'k1');
const newRing = ring('k2', 'k1', 'k2');

let fixture;
let old;
before(async () => {
  fixture = await vaultFixture();
  old = postgresValues(fixture.store, oldRing);
});
after(() => fixture.db.drop());

const seed = async (slug, count) => {
  const env = await fixture.make(slug);
  const set = Object.fromEntries(Array.from({length: count}, (_, index) => ['NAME_' + index, 'value-' + index]));
  await old.save('billing', env.slug, readValuesInput({set}), env.revision, actor);
  const {rows: [row]} = await fixture.db.admin.query('SELECT id FROM envsync_environments WHERE slug = $1', [env.slug]);
  return {...env, id: row.id};
};
const idsOf = async slug => (await fixture.rows(slug)).map(row => newRing.keyIdOf(row.sealed));
const plainOf = async slug => (await fixture.rows(slug)).map(row => newRing.open(row.sealed, sealContext('billing', row.environment_id, row.key)).toString());

test('rekey seals values again with the active key, keeps every value, and a second run changes nothing', async () => {
  const env = await seed('Rekey all', 5);
  const before = await fixture.db.admin.query('SELECT updated_at FROM envsync_environments WHERE slug = $1', [env.slug]);
  const done = await rekey(fixture.db.admin, newRing, {batch: 2});
  assert.deepEqual([done.values >= 5, done.blocked, done.done], [true, 0, true]);
  assert.deepEqual(await idsOf(env.slug), Array(5).fill('k2'));
  assert.deepEqual(await plainOf(env.slug), Array.from({length: 5}, (_, index) => 'value-' + index));
  assert.deepEqual((await fixture.db.admin.query("SELECT DISTINCT key_id FROM envsync_values WHERE environment_id = $1", [env.id])).rows, [{key_id: 'k2'}]);
  assert.equal((await rekey(fixture.db.admin, newRing, {batch: 2})).values, 0);
  assert.deepEqual((await fixture.db.admin.query('SELECT updated_at FROM envsync_environments WHERE slug = $1', [env.slug])).rows, before.rows, 'the environment is not changed, so no revision moves');
  assert.ok((await fixture.db.admin.query("SELECT 1 FROM envsync_key_checks WHERE key_id = 'k2'")).rowCount, 'the new key is recorded');
});

test('rekey resumes after interruption, whether it was paused or stopped by an error', async () => {
  const env = await seed('Rekey resume', 6);
  const paused = await rekey(fixture.db.admin, newRing, {batch: 2, maxBatches: 1});
  assert.equal(paused.done, false);
  const middle = await idsOf(env.slug);
  assert.ok(middle.includes('k1') && middle.includes('k2'), 'some rows are done and some are not');
  // An error part-way: the batch in progress is rolled back, the earlier ones stay.
  let updates = 0;
  const failing = {query: (sql, args) => {
    if (/^UPDATE envsync_values/.test(sql) && ++updates === 2) return Promise.reject(new Error('connection lost'));
    return fixture.db.admin.query(sql, args);
  }};
  await assert.rejects(rekey(failing, newRing, {batch: 2}), /connection lost/);
  assert.deepEqual(await plainOf(env.slug), Array.from({length: 6}, (_, index) => 'value-' + index), 'every row still opens');
  const finished = await rekey(fixture.db.admin, newRing, {batch: 2});
  assert.equal(finished.done, true);
  assert.deepEqual(await idsOf(env.slug), Array(6).fill('k2'));
  assert.deepEqual(await plainOf(env.slug), Array.from({length: 6}, (_, index) => 'value-' + index));
});

test('rekey also seals authenticator secrets again, and leaves what it cannot open exactly as it was', async () => {
  const context = (user, name) => ({purpose: 'totp', scope: user, name});
  await fixture.db.admin.query('INSERT INTO envsync_totp(user_id, secret, pending) VALUES ($1, $2, $3)', ['owner', oldRing.seal('SECRET-ONE', context('owner', 'secret')), oldRing.seal('PENDING-ONE', context('owner', 'pending'))]);
  const lost = await seed('Rekey lost', 1);
  const stranger = ring('k3', 'k3');
  const sealedByLost = stranger.seal('unreachable', sealContext('billing', lost.id, 'NAME_0'));
  await fixture.db.admin.query('UPDATE envsync_values SET sealed = $2, key_id = $3 WHERE environment_id = $1', [lost.id, sealedByLost, 'k3']);
  const lines = [];
  await assert.rejects(runOperator(['rekey'], fixture.db.admin, line => lines.push(line), {keyring: newRing}), /Not everything/);
  const {rows: [row]} = await fixture.db.admin.query("SELECT secret, pending FROM envsync_totp WHERE user_id = 'owner'");
  assert.equal(newRing.open(row.secret, context('owner', 'secret')).toString(), 'SECRET-ONE');
  assert.equal(newRing.open(row.pending, context('owner', 'pending')).toString(), 'PENDING-ONE');
  assert.equal(newRing.keyIdOf(row.secret), 'k2');
  assert.equal((await fixture.rows(lost.slug))[0].sealed, sealedByLost, 'untouched');
  assert.match(lines.join('\n'), /1 sealed item\(s\) could not be opened/);
  assert.equal(lines.join('\n').includes('unreachable'), false);
  await assert.rejects(runOperator(['rekey'], fixture.db.admin, () => {}), /ENVSYNC_KEYS_FILE/);
});

test('rekey refuses a key file whose active key has the id of a recorded key but other bytes, and seals nothing', async () => {
  const env = await seed('Rekey wrong file', 2);
  const other = createKeyring(parseKeyFile({active: 'k2', keys: {k1, k2: k3}}));
  await rekey(fixture.db.admin, newRing, {batch: 2});
  const before = await idsOf(env.slug);
  await assert.rejects(rekey(fixture.db.admin, other), /not the key this database was set up with/);
  assert.deepEqual(await idsOf(env.slug), before);
});
