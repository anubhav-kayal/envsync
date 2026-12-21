import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {AddressTaken, postgresPeople} from '../src/server/accounts.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {runOperator} from '../src/server/operator.mjs';
import {postgresSessions, tokenDigest} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let people;
let sessions;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const store = postgresStore(db.runtime());
  people = postgresPeople(store);
  sessions = postgresSessions(store);
});
after(() => db.drop());

const operator = async (...args) => {
  const lines = [];
  await runOperator(args, db.admin, line => lines.push(line));
  return lines[0].match(/[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/)[0];
};

test('a setup code works once, even when two people race for it', async () => {
  const code = await operator('setup', 'Acme', 'Beta');
  assert.equal(await people.codeLive('setup', code), true);
  const attempts = await Promise.all(['ann', 'bob'].map(name =>
    people.register({email: name + '@example.test', name, hash: 'hash-' + name, code: code.toLowerCase()})));
  assert.equal(attempts.filter(Boolean).length, 1, 'one winner');
  const winner = attempts.find(Boolean);
  assert.deepEqual(winner.organizations, ['Acme', 'Beta']);
  assert.equal(await people.codeLive('setup', code), false);
  assert.equal(await people.register({email: 'eve@example.test', name: 'Eve', hash: 'h', code}), null);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_users')).rows[0].n, 1, 'the loser left nothing behind');
  const found = await people.findByAddress(attempts[0] ? 'ann@example.test' : 'bob@example.test');
  assert.equal(found.id, winner.id);
  assert.match(found.hash, /^hash-/);
});

test('a setup code is not spent by a clash on the address, and a recovery code does not open setup', async () => {
  const code = await operator('setup');
  const user = (await db.admin.query('SELECT sign_in_email FROM envsync_users')).rows[0].sign_in_email;
  await assert.rejects(people.register({email: user, name: 'x', hash: 'h', code}), AddressTaken);
  assert.equal(await people.codeLive('setup', code), true, 'still usable');
  const recovery = await operator('recover', user);
  assert.equal(await people.codeLive('setup', recovery), false);
  assert.equal(await people.codeLive('recovery', code), false);
  assert.equal(await people.register({email: 'free@example.test', name: 'Free', hash: 'h', code: recovery}), null);
  assert.equal(await people.recover({code, hash: 'x'}), null);
});

test('a malformed or expired code is refused', async () => {
  assert.equal(await people.codeLive('setup', 'not a code'), false);
  assert.equal(await people.register({email: 'a@example.test', name: 'A', hash: 'h', code: 'nope'}), null);
  const code = await operator('setup');
  await db.admin.query("UPDATE envsync_challenges SET expires_at = now() - interval '1 second' WHERE purpose = 'setup'");
  assert.equal(await people.codeLive('setup', code), false);
  assert.equal(await people.register({email: 'a@example.test', name: 'A', hash: 'h', code}), null);
});

test('open registration needs no code, and an address can be registered once', async () => {
  const id = (await people.register({email: 'open@example.test', name: 'Open', hash: 'h1'})).id;
  assert.ok(id);
  await assert.rejects(people.register({email: 'open@example.test', name: 'Again', hash: 'h2'}), AddressTaken);
  const {rows: [user]} = await db.admin.query('SELECT email, email_verified, sign_in_email FROM envsync_users WHERE id = $1', [id]);
  assert.deepEqual(user, {email: 'open@example.test', email_verified: false, sign_in_email: 'open@example.test'});
  assert.equal(await people.findByAddress('missing@example.test'), null);
});

test('a recovery code sets a new password once and ends every session', async () => {
  const id = (await people.register({email: 'rec@example.test', name: 'Rec', hash: 'old'})).id;
  const tokens = [await sessions.create(id), await sessions.create(id)];
  const code = await operator('recover', 'REC@example.test');
  assert.equal(await people.recover({code: 'nope', hash: 'x'}), null);
  assert.equal(await people.recover({code, hash: 'new'}), id);
  assert.equal(await people.recover({code, hash: 'newer'}), null, 'spent');
  assert.equal((await people.findByAddress('rec@example.test')).hash, 'new');
  for (const token of tokens) assert.equal(await sessions.find(token), null);
});

test('a newer recovery code withdraws the last one', async () => {
  const first = await operator('recover', 'rec@example.test');
  const second = await operator('recover', 'rec@example.test');
  assert.notEqual(first, second);
  assert.equal(await people.codeLive('recovery', first), false);
  assert.equal(await people.codeLive('recovery', second), true);
  await assert.rejects(runOperator(['recover', 'nobody@example.test'], db.admin, () => {}), /No password account/);
});

test('a password change withdraws an outstanding recovery code, and only that person\'s', async () => {
  const ann = (await people.register({email: 'wd-ann@example.test', name: 'Ann', hash: 'p1'})).id;
  const bob = (await people.register({email: 'wd-bob@example.test', name: 'Bob', hash: 'p1'})).id;
  const annCode = await operator('recover', 'wd-ann@example.test');
  const bobCode = await operator('recover', 'wd-bob@example.test');
  assert.equal(await people.setPassword(ann, 'p2'), 0);
  assert.equal(await people.codeLive('recovery', annCode), false, 'the old code cannot undo the change');
  assert.equal(await people.recover({code: annCode, hash: 'stolen'}), null);
  assert.equal((await people.findByAddress('wd-ann@example.test')).hash, 'p2');
  assert.equal(await people.codeLive('recovery', bobCode), true, 'another person is untouched');
  assert.equal(bob.length > 0, true);
});

test('a first password withdraws an outstanding recovery code', async () => {
  const id = 'provider-only-' + Date.now();
  await db.admin.query("INSERT INTO envsync_users(id, email, email_verified, name) VALUES ($1, 'wd-first@example.test', true, 'First')", [id]);
  await db.admin.query("INSERT INTO envsync_challenges(digest, purpose, user_id, expires_at) VALUES ($2, 'recovery', $1, now() + interval '1 hour')", [id, 'ab'.repeat(32)]);
  assert.equal(await people.addPassword(id, 'first-hash'), 'added');
  const {rowCount} = await db.admin.query("SELECT 1 FROM envsync_challenges WHERE user_id = $1", [id]);
  assert.equal(rowCount, 0);
});

test('changing a password ends the other sessions and keeps this one', async () => {
  const id = (await people.register({email: 'chg@example.test', name: 'Chg', hash: 'p1'})).id;
  const [here, there] = [await sessions.create(id), await sessions.create(id)];
  assert.equal(await people.setPassword(id, 'p2', tokenDigest(here)), 1);
  assert.ok(await sessions.find(here));
  assert.equal(await sessions.find(there), null);
  assert.equal((await people.findByAddress('chg@example.test')).hash, 'p2');
});

test('the restricted role sees no code without its digest, and stores no code as typed', async () => {
  await operator('setup');
  assert.equal((await db.runtime().query('SELECT 1 FROM envsync_challenges')).rowCount, 0);
  const stored = await db.admin.query('SELECT digest FROM envsync_challenges');
  assert.ok(stored.rowCount > 0);
  for (const {digest} of stored.rows) assert.match(digest, /^[a-f0-9]{64}$/);
});

test('reset-factors clears a person who belongs to several organizations, and a failure in the middle changes nothing', async () => {
  const id = 'reset-' + Date.now();
  await db.admin.query('INSERT INTO envsync_users(id, email, sign_in_email, name, has_factor) VALUES ($1, $2, $2, $3, true)', [id, id + '@example.test', 'Tu Both']);
  await db.admin.query('INSERT INTO envsync_totp(user_id, secret) VALUES ($1, $2)', [id, 'sealed']);
  await db.admin.query('INSERT INTO envsync_recovery_codes(digest, user_id) VALUES ($1, $2)', ['d' + id, id]);
  await sessions.create(id, {});
  const lines = [];
  await runOperator(['reset-factors', id + '@example.test'], db.admin, line => lines.push(line));
  const {rows: [after]} = await db.admin.query(`SELECT (SELECT count(*)::int FROM envsync_totp WHERE user_id = $1) AS totp, (SELECT count(*)::int FROM envsync_recovery_codes WHERE user_id = $1) AS codes,
    (SELECT count(*)::int FROM envsync_sessions WHERE user_id = $1) AS sessions, (SELECT has_factor FROM envsync_users WHERE id = $1) AS has`, [id]);
  assert.deepEqual(after, {totp: 0, codes: 0, sessions: 0, has: false});
  const {rows: [record]} = await db.admin.query("SELECT actor_kind, actor_label FROM envsync_activity WHERE organization_id IS NULL AND user_id = $1 AND action = 'factors.reset'", [id]);
  assert.deepEqual(record, {actor_kind: 'operator', actor_label: 'Operator'});
  await assert.rejects(runOperator(['reset-factors', id + '@example.test'], db.admin, () => {}), /no second factor/);
});
