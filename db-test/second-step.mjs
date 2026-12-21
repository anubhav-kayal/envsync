import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresPeople} from '../src/server/accounts.mjs';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let factors;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  factors = postgresFactors(store, createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}})));
});
after(() => db.drop());

async function person(hasFactor = true) {
  const id = randomUUID();
  await db.admin.query('INSERT INTO envsync_users(id, email, sign_in_email, name, has_factor) VALUES ($1, $2, $2, $3, $4)', [id, id + '@example.test', 'Ola Owner', hasFactor]);
  await db.admin.query("INSERT INTO envsync_credentials(user_id, password_hash) VALUES ($1, 'hash-one')", [id]);
  return id;
}

test('a waiting second step is found by its secret, holds only the page to return to, and is spent once', async () => {
  const id = await person();
  assert.equal(await factors.hasFactor(id), true);
  assert.equal(await factors.hasFactor(await person(false)), false);
  const token = await factors.secondStep.start(id, {after: {returnTo: '#/projects/billing'}});
  assert.deepEqual(await factors.secondStep.peek(token), {userId: id, after: {returnTo: '#/projects/billing'}});
  assert.equal(await factors.secondStep.peek('x'.repeat(43)), null);
  const results = await Promise.all(Array.from({length: 6}, () => factors.secondStep.spend(token)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await factors.secondStep.peek(token), null);
  const {rows} = await db.admin.query("SELECT digest FROM envsync_challenges WHERE purpose = 'second-step'");
  assert.ok(rows.every(row => row.digest !== token), 'the secret is stored only as a digest');
});

test('it is not a session: no session exists, and the secret opens nothing in the sessions table', async () => {
  const id = await person();
  const token = await factors.secondStep.start(id);
  const sessions = postgresSessions(store);
  assert.equal(await sessions.find(token), null);
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_sessions WHERE user_id = $1', [id])).rowCount, 0);
});

test('it ends after ten minutes, and the hourly cleanup removes it', async () => {
  const id = await person();
  const token = await factors.secondStep.start(id);
  await db.admin.query("UPDATE envsync_challenges SET expires_at = now() - interval '1 second' WHERE purpose = 'second-step' AND user_id = $1", [id]);
  assert.equal(await factors.secondStep.peek(token), null);
  assert.equal(await factors.secondStep.spend(token), null);
  const gone = await store.within({'envsync.maintenance': 'on'}, client => client.query("DELETE FROM envsync_challenges WHERE purpose = 'second-step' AND user_id = $1", [id]));
  assert.equal(gone.rowCount, 1);
});

test('a password changed after the check stops the sign-in, and a change afterwards ends the waiting one', async () => {
  const id = await person();
  assert.equal(await factors.secondStep.start(id, {passwordHash: 'old-hash'}), null, 'the stored hash is not the one that was checked');
  const token = await factors.secondStep.start(id, {passwordHash: 'hash-one'});
  assert.ok(token);
  await postgresPeople(store).setPassword(id, 'hash-two');
  assert.equal(await factors.secondStep.peek(token), null);
});

test('a session made after the second step says when it was passed, and one made without does not', async () => {
  const id = await person();
  const sessions = postgresSessions(store);
  const plain = await sessions.create(id);
  const second = await sessions.create(id, {secondFactor: true});
  assert.equal((await sessions.find(plain)).secondFactorAt, null);
  assert.ok((await sessions.find(second)).secondFactorAt);
});
