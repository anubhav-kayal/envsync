import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {passkeyLimit, postgresPasskeys} from '../src/server/passkeys.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {hotp, stepAt} from '../src/server/totp.mjs';
import {softPasskey} from '../test/lib/soft-passkey.mjs';
import {freshDatabase} from './lib/database.mjs';

const origin = 'https://envsync.example.invalid';
let db;
let store;
let passkeys;
let factors;
async function person() {
  const id = randomUUID();
  await db.admin.query('INSERT INTO envsync_users(id, email, name) VALUES ($1, $2, $3)', [id, id + '@example.test', 'Ola Owner']);
  return id;
}
/** Registers a software passkey for a person and returns it. */
async function enrol(userId, name, key = softPasskey({origin})) {
  const options = await passkeys.beginRegistration(userId, {account: 'owner@example.test'});
  return {key, outcome: await passkeys.finishRegistration(userId, key.register(options), name)};
}
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  passkeys = postgresPasskeys(store, {origin});
  factors = postgresFactors(store, null, undefined, passkeys);
});
after(() => db.drop());

test('registering stores only the public half and makes the person have a second factor', async () => {
  const id = await person();
  assert.equal(await factors.hasFactor(id), false);
  const {key, outcome} = await enrol(id, '  Office key  ');
  assert.deepEqual(outcome, {result: 'added', first: true});
  assert.equal(await factors.hasFactor(id), true);
  const [item] = await passkeys.list(id);
  assert.equal(item.id, key.id);
  assert.equal(item.name, 'Office key');
  assert.equal(JSON.stringify(item).includes('public'), false);
  const {rows: [row]} = await db.admin.query('SELECT public_key FROM envsync_passkeys WHERE id = $1', [key.id]);
  assert.ok(row.public_key.length > 50);
});

test('a registration is refused for a wrong origin, a spent challenge or a passkey someone already has', async () => {
  const id = await person();
  const options = await passkeys.beginRegistration(id, {account: 'owner@example.test'});
  const elsewhere = softPasskey({origin});
  assert.equal((await passkeys.finishRegistration(id, elsewhere.register(options, {from: 'https://evil.example.invalid'}))).result, 'wrong');
  assert.equal((await passkeys.finishRegistration(id, elsewhere.register(options))).result, 'wrong', 'the challenge was spent by the first try');
  const {key} = await enrol(id, 'First');
  const other = await person();
  const again = await passkeys.beginRegistration(other, {account: 'other@example.test'});
  assert.equal((await passkeys.finishRegistration(other, key.register(again))).result, 'exists');
  assert.equal(await factors.hasFactor(other), false);
});

test('at most ten passkeys', async () => {
  const id = await person();
  for (let n = 0; n < passkeyLimit; n += 1) assert.equal((await enrol(id, 'Key ' + n)).outcome.result, 'added');
  assert.equal(await passkeys.count(id), passkeyLimit);
  assert.equal(await passkeys.beginRegistration(id, {account: 'a'}), null);
});

test('two registrations with one challenge add one passkey', async () => {
  const id = await person();
  const options = await passkeys.beginRegistration(id, {account: 'a'});
  const results = await Promise.all([softPasskey({origin}), softPasskey({origin})].map(key => passkeys.finishRegistration(id, key.register(options))));
  assert.deepEqual(results.map(item => item.result).sort(), ['added', 'wrong']);
});

test('using a passkey checks the challenge once and moves the counter forward', async () => {
  const id = await person();
  const {key} = await enrol(id, 'Laptop');
  const options = await passkeys.beginAssertion(id, 'session-1');
  assert.equal(options.allowCredentials[0].id, key.id);
  const response = key.assert(options);
  assert.equal(await passkeys.assert(id, 'session-1', response), true);
  assert.equal(await passkeys.assert(id, 'session-1', response), false, 'the same answer cannot be used twice');
  const next = await passkeys.beginAssertion(id, 'session-1');
  assert.equal(await passkeys.assert(id, 'session-1', key.assert(next, {count: 1})), false, 'a counter that did not go up is refused');
  const {rows: [row]} = await db.admin.query('SELECT counter FROM envsync_passkeys WHERE id = $1', [key.id]);
  assert.equal(Number(row.counter), 1);
});

test('an answer made for one session does not work for another, or for another person', async () => {
  const [a, b] = [await person(), await person()];
  const {key} = await enrol(a, 'Phone');
  await enrol(b, 'Other');
  const options = await passkeys.beginAssertion(a, 'one');
  assert.equal(await passkeys.assert(a, 'two', key.assert(options)), false);
  const again = await passkeys.beginAssertion(a, 'one');
  assert.equal(await passkeys.assert(b, 'one', key.assert(again)), false);
  assert.equal(await passkeys.beginAssertion(await person(), 'x'), null, 'a person with no passkey has nothing to use');
});

test('removing the last passkey removes the second factor and the recovery codes behind it', async () => {
  const id = await person();
  const {key} = await enrol(id, 'Only');
  assert.equal((await factors.recovery.regenerate(id)).length, 8);
  assert.equal(await passkeys.remove(await person(), key.id), false, 'another person cannot remove it');
  assert.equal(await passkeys.remove(id, key.id), true);
  assert.equal(await factors.hasFactor(id), false);
  assert.deepEqual(await factors.recovery.remaining(id), {left: 0, low: false});
});

test('one passkey left keeps the second factor', async () => {
  const id = await person();
  const {key} = await enrol(id, 'One');
  await enrol(id, 'Two');
  await passkeys.remove(id, key.id);
  assert.equal(await factors.hasFactor(id), true);
});

test('removing the last two factors at the same time leaves no factor and no recovery codes', async () => {
  const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
  const both = postgresFactors(store, keyring, undefined, passkeys);
  for (let round = 0; round < 8; round++) {
    const id = await person();
    const {key} = await enrol(id, 'Office key');
    await both.totp.begin(id);
    const {rows: [row]} = await db.admin.query('SELECT pending FROM envsync_totp WHERE user_id = $1', [id]);
    const code = hotp(keyring.open(row.pending, {purpose: 'totp', scope: id, name: 'pending'}), stepAt(Date.now()));
    assert.equal(await both.totp.confirm(id, code), 'done');
    assert.ok(await both.recovery.regenerate(id));
    await Promise.all([both.totp.remove(id), passkeys.remove(id, key.id)]);
    const {rows: [left]} = await db.admin.query(`SELECT has_factor, (SELECT count(*)::int FROM envsync_recovery_codes WHERE user_id = $1) AS codes FROM envsync_users WHERE id = $1`, [id]);
    assert.deepEqual(left, {has_factor: false, codes: 0}, 'round ' + round);
  }
});

test('adding and removing a passkey are in the person\'s security record, by name and never with key material', async () => {
  const id = await person();
  const {key} = await enrol(id, 'Desk key');
  const stranger = await person();
  assert.equal(await passkeys.remove(stranger, key.id), false);
  assert.equal(await passkeys.remove(id, key.id), true);
  const {rows} = await db.admin.query("SELECT action, subject_id, subject_label, actor_label, detail::text AS detail FROM envsync_activity WHERE user_id = $1 AND organization_id IS NULL ORDER BY id", [id]);
  assert.deepEqual(rows.map(row => [row.action, row.subject_id, row.subject_label, row.actor_label]), [
    ['factor.added', 'passkey', 'Desk key', 'Ola Owner'], ['factor.removed', 'passkey', 'Desk key', 'Ola Owner']]);
  assert.equal(JSON.stringify(rows).includes(key.id), false);
  assert.deepEqual((await db.admin.query('SELECT 1 FROM envsync_activity WHERE user_id = $1', [stranger])).rows, [], 'a refused removal records nothing');
});
