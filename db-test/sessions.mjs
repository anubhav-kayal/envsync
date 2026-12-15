import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {postgresSessions, tokenDigest} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let sessions;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  sessions = postgresSessions(store);
  for (const id of ['u-ann', 'u-bob']) {
    await store.within({'envsync.user': id}, client => client.query('INSERT INTO envsync_users(id, name) VALUES ($1, $1)', [id]));
  }
});
after(() => db.drop());

const row = token => db.admin.query('SELECT * FROM envsync_sessions WHERE digest = $1', [tokenDigest(token)]).then(result => result.rows[0]);

test('the restricted role can create, find, list and end sessions, and only the digest is stored', async () => {
  const token = await sessions.create('u-ann', {label: 'Firefox on Linux', address: '203.0.113.9'});
  const stored = await row(token);
  assert.equal(stored.digest, tokenDigest(token));
  assert.equal(stored.label, 'Firefox on Linux');
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_sessions WHERE digest = $1', [token])).rowCount, 0, 'the secret itself is not stored');
  const found = await sessions.find(token);
  assert.equal(found.userId, 'u-ann');
  assert.equal(found.digest, tokenDigest(token));
  assert.equal(await sessions.find(await sessions.create('u-bob').then(() => 'a'.repeat(43))), null, 'an unknown cookie finds nothing');
  assert.equal((await sessions.list('u-ann')).length, 1);
  assert.equal((await sessions.list('u-bob')).length, 1);
  await sessions.end(token);
  assert.equal(await sessions.find(token), null);
  assert.equal(await row(token), undefined);
});

test('idle time slides at most once a minute and never past seven days', async () => {
  const token = await sessions.create('u-ann');
  const before = await row(token);
  await sessions.find(token);
  assert.deepEqual((await row(token)).expires_at, before.expires_at, 'a fresh session is not rewritten');
  await db.admin.query(`UPDATE envsync_sessions SET seen_at = now() - interval '5 minutes',
    expires_at = now() + interval '1 hour', created_at = now() - interval '6 days 23 hours 50 minutes' WHERE digest = $1`, [tokenDigest(token)]);
  assert.ok(await sessions.find(token));
  const slid = await row(token);
  const {rows: [{left}]} = await db.admin.query(
    'SELECT extract(epoch from expires_at - now()) AS left FROM envsync_sessions WHERE digest = $1', [tokenDigest(token)]);
  assert.ok(left > 400 && left < 700, 'capped by the seven-day limit, about ten minutes left, got ' + left);
  assert.ok(slid.seen_at > before.seen_at);
});

test('an idle or over-age session is not found', async () => {
  const idle = await sessions.create('u-ann');
  await db.admin.query("UPDATE envsync_sessions SET expires_at = now() - interval '1 second' WHERE digest = $1", [tokenDigest(idle)]);
  assert.equal(await sessions.find(idle), null);
  const old = await sessions.create('u-ann');
  await db.admin.query("UPDATE envsync_sessions SET created_at = now() - interval '7 days 1 minute' WHERE digest = $1", [tokenDigest(old)]);
  assert.equal(await sessions.find(old), null);
  assert.equal((await sessions.list('u-ann')).some(item => item.digest === tokenDigest(old)), false, 'it is not listed either');
});

test('ending the others keeps the named session, and one person cannot end another\'s', async () => {
  await db.admin.query('DELETE FROM envsync_sessions');
  const [keep, other, bob] = [await sessions.create('u-ann'), await sessions.create('u-ann'), await sessions.create('u-bob')];
  assert.equal(await sessions.endOthers('u-ann', tokenDigest(keep)), 1);
  assert.ok(await sessions.find(keep));
  assert.equal(await sessions.find(other), null);
  assert.ok(await sessions.find(bob), 'another person is untouched');
  assert.equal(await sessions.endOthers('u-ann'), 1, 'without a keep it ends all of them');
  assert.ok(await sessions.find(bob));
});
