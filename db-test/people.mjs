import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {accountTables} from '../src/server/people-schema.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let runtime;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  runtime = db.runtime();
  store = postgresStore(runtime);
});
after(() => db.drop());

const digest = () => randomBytes(16).toString('hex');
const as = (settings, sql, args = []) => store.within(settings, client => client.query(sql, args));
const newUser = (id, fields = {}) => as({'envsync.user': id},
  'INSERT INTO envsync_users(id, email, email_verified, sign_in_email) VALUES ($1, $2, $3, $4)',
  [id, fields.email ?? null, Boolean(fields.verified), fields.signIn ?? null]);
const session = (user, id, expires = "now() + interval '12 hours'", created = 'now()') => db.admin.query(
  `INSERT INTO envsync_sessions(digest, user_id, expires_at, created_at) VALUES ($1, $2, ${expires}, ${created})`, [id, user]);

test('the restricted role passes the account checks, and today\'s mode needs none of these grants', async () => {
  await verifyRestrictedRole(runtime, {accounts: true});
  assert.deepEqual(await startupProblems(runtime, undefined, {accounts: true}), []);
  const plain = await freshDatabase({role: true});
  try {
    await migrate(plain.admin, undefined, {runtimeRole: plain.roleName});
    assert.deepEqual(await startupProblems(plain.runtime()), [], 'today\'s mode is satisfied without them');
    const text = (await startupProblems(plain.runtime(), undefined, {accounts: true})).join('\n');
    for (const {table} of accountTables) assert.ok(text.includes(' ON ' + table + ' TO '), table);
    assert.match(text, /ENVSYNC_ACCOUNTS=true/);
  } finally {
    await plain.drop();
  }
});

test('a person sees and changes only their own row, and cannot create one for someone else', async () => {
  await newUser('u-ann', {email: 'ann@example.test', verified: true});
  await newUser('u-bob', {signIn: 'bob@example.test'});
  const mine = await as({'envsync.user': 'u-ann'}, 'SELECT id FROM envsync_users');
  assert.deepEqual(mine.rows, [{id: 'u-ann'}]);
  assert.equal((await runtime.query('SELECT id FROM envsync_users')).rowCount, 0, 'no scope sees nothing');
  await assert.rejects(as({'envsync.user': 'u-ann'}, "INSERT INTO envsync_users(id) VALUES ('u-eve')"), {code: '42501'});
  const other = await as({'envsync.user': 'u-ann'}, "UPDATE envsync_users SET name = 'x' WHERE id = 'u-bob'");
  assert.equal(other.rowCount, 0);
  const own = await as({'envsync.user': 'u-ann'}, "UPDATE envsync_users SET name = 'Ann' WHERE id = 'u-ann'");
  assert.equal(own.rowCount, 1);
  await assert.rejects(as({'envsync.user': 'u-ann'}, "UPDATE envsync_users SET id = 'u-bob' WHERE id = 'u-ann'"), {code: '42501'});
});

test('the sign-in address scope opens one user row for reading, and nothing else', async () => {
  const found = await as({'envsync.login': 'bob@example.test'}, 'SELECT id FROM envsync_users');
  assert.deepEqual(found.rows, [{id: 'u-bob'}]);
  assert.equal((await as({'envsync.login': 'ann@example.test'}, 'SELECT id FROM envsync_users')).rows[0].id, 'u-ann');
  assert.equal((await as({'envsync.login': 'nobody@example.test'}, 'SELECT id FROM envsync_users')).rowCount, 0);
  assert.equal((await as({'envsync.login': 'bob@example.test'}, "UPDATE envsync_users SET name = 'x'")).rowCount, 0, 'read only');
  await assert.rejects(as({'envsync.login': 'eve@example.test'}, "INSERT INTO envsync_users(id) VALUES ('u-eve')"), {code: '42501'});
  assert.equal((await as({'envsync.login': 'bob@example.test'}, 'SELECT * FROM envsync_credentials')).rowCount, 0);
});

test('an unverified registration cannot block a verified sign-up, but two verified ones clash', async () => {
  await newUser('u-squat', {email: 'owner@example.test', verified: false});
  await newUser('u-owner', {email: 'owner@example.test', verified: true});
  await assert.rejects(newUser('u-dup', {email: 'owner@example.test', verified: true}), {code: '23505'});
  await assert.rejects(newUser('u-dup2', {signIn: 'bob@example.test'}), {code: '23505'});
  await assert.rejects(newUser('u-up', {email: 'Upper@Example.test'}), {code: '23514'});
  await assert.rejects(db.admin.query("INSERT INTO envsync_users(id, email_verified) VALUES ('u-bad', true)"), {code: '23514'});
});

test('an identity is read by its issuer and subject, or by its owner, and is never writable from the lookup scope', async () => {
  await as({'envsync.user': 'u-ann'}, 'INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ($1, $2, $3)',
    ['https://login.example.test', 'subject-1', 'u-ann']);
  await assert.rejects(as({'envsync.user': 'u-bob'}, 'INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ($1, $2, $3)',
    ['https://login.example.test', 'subject-2', 'u-ann']), {code: '42501'});
  const hit = await as({'envsync.identity': 'https://login.example.test\nsubject-1'}, 'SELECT user_id FROM envsync_identities');
  assert.deepEqual(hit.rows, [{user_id: 'u-ann'}]);
  assert.equal((await as({'envsync.identity': 'https://login.example.test\nsubject-9'}, 'SELECT 1 FROM envsync_identities')).rowCount, 0);
  assert.equal((await as({'envsync.user': 'u-bob'}, 'SELECT 1 FROM envsync_identities')).rowCount, 0);
  await assert.rejects(as({'envsync.identity': 'https://login.example.test\nsubject-1'},
    'INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ($1, $2, $3)', ['https://login.example.test', 'subject-3', 'u-ann']), {code: '42501'});
  assert.equal((await as({'envsync.identity': 'https://login.example.test\nsubject-1'}, 'DELETE FROM envsync_identities')).rowCount, 0);
});

test('a password hash is visible and writable only to its own person', async () => {
  await as({'envsync.user': 'u-bob'}, "INSERT INTO envsync_credentials(user_id, password_hash) VALUES ('u-bob', 'hash-b')");
  await assert.rejects(as({'envsync.user': 'u-ann'}, "INSERT INTO envsync_credentials(user_id, password_hash) VALUES ('u-bob', 'x')"), {code: '42501'});
  assert.equal((await as({'envsync.user': 'u-ann'}, 'SELECT * FROM envsync_credentials')).rowCount, 0);
  assert.equal((await as({'envsync.login': 'bob@example.test'}, 'SELECT * FROM envsync_credentials')).rowCount, 0);
  assert.equal((await as({'envsync.user': 'u-bob'}, "UPDATE envsync_credentials SET password_hash = 'hash-2'")).rowCount, 1);
});

test('a cookie digest opens its own session, a person lists theirs, and nobody else sees them', async () => {
  const [first, second, third] = [digest(), digest(), digest()];
  await session('u-ann', first);
  await session('u-ann', second);
  await session('u-bob', third);
  assert.deepEqual((await as({'envsync.credential': first}, 'SELECT digest FROM envsync_sessions')).rows, [{digest: first}]);
  assert.equal((await as({'envsync.credential': digest()}, 'SELECT 1 FROM envsync_sessions')).rowCount, 0);
  assert.equal((await as({'envsync.user': 'u-ann'}, 'SELECT 1 FROM envsync_sessions')).rowCount, 2);
  assert.equal((await runtime.query('SELECT 1 FROM envsync_sessions')).rowCount, 0);
  const touched = await as({'envsync.credential': first}, "UPDATE envsync_sessions SET seen_at = now() WHERE digest = $1", [first]);
  assert.equal(touched.rowCount, 1);
  assert.equal((await as({'envsync.credential': first}, 'UPDATE envsync_sessions SET seen_at = now() WHERE digest = $1', [third])).rowCount, 0);
  await assert.rejects(as({'envsync.user': 'u-bob'}, "INSERT INTO envsync_sessions(digest, user_id, expires_at) VALUES ($1, 'u-ann', now() + interval '1 hour')", [digest()]), {code: '42501'});
  assert.equal((await as({'envsync.user': 'u-ann'}, "DELETE FROM envsync_sessions WHERE digest <> $1", [first])).rowCount, 1, 'sign out the others');
  assert.equal((await as({'envsync.credential': first}, 'DELETE FROM envsync_sessions')).rowCount, 1, 'sign out this one');
});

test('cleanup removes idle and over-age sessions and expired challenges, and nothing live', async () => {
  const [idle, old, live] = [digest(), digest(), digest()];
  await session('u-ann', idle, "now() - interval '1 minute'");
  await session('u-ann', old, "now() + interval '1 hour'", "now() - interval '8 days'");
  await session('u-ann', live, "now() + interval '1 hour'", "now() - interval '6 days'");
  const [stale, fresh] = [digest(), digest()];
  await db.admin.query(`INSERT INTO envsync_challenges(digest, purpose, expires_at) VALUES
    ($1, 'oidc', now() - interval '1 minute'), ($2, 'oidc', now() + interval '5 minutes')`, [stale, fresh]);
  const removed = await store.cleanup({accounts: true});
  assert.equal(removed.envsync_sessions, 2);
  assert.equal(removed.envsync_challenges, 1);
  const left = await db.admin.query('SELECT digest FROM envsync_sessions WHERE user_id = $1', ['u-ann']);
  assert.deepEqual(left.rows.map(row => row.digest), [live]);
  assert.equal((await db.admin.query('SELECT 1 FROM envsync_challenges WHERE digest = $1', [fresh])).rowCount, 1);
  assert.equal('envsync_sessions' in await store.cleanup(), false, 'today\'s mode does not touch them');
  // The maintenance scope opens nothing that is still valid.
  assert.equal((await as({'envsync.maintenance': 'on'}, 'SELECT 1 FROM envsync_sessions')).rowCount, 0);
  assert.equal((await as({'envsync.maintenance': 'on'}, 'DELETE FROM envsync_challenges')).rowCount, 0);
});

test('a challenge is added, read and used up only with its own digest', async () => {
  const code = digest();
  await as({'envsync.credential': code}, "INSERT INTO envsync_challenges(digest, purpose, data, expires_at) VALUES ($1, 'setup', '{}', now() + interval '1 hour')", [code]);
  await assert.rejects(as({'envsync.credential': code}, "INSERT INTO envsync_challenges(digest, purpose, expires_at) VALUES ($1, 'setup', now() + interval '1 hour')", [digest()]), {code: '42501'});
  assert.equal((await as({'envsync.credential': digest()}, 'SELECT 1 FROM envsync_challenges')).rowCount, 0);
  assert.equal((await as({'envsync.credential': code}, 'DELETE FROM envsync_challenges')).rowCount, 1);
  assert.equal((await as({'envsync.credential': code}, 'DELETE FROM envsync_challenges')).rowCount, 0, 'a code works once');
  for (const table of ['envsync_users', 'envsync_identities', 'envsync_credentials', 'envsync_sessions', 'envsync_challenges']) {
    await assert.rejects(runtime.query(`TRUNCATE ${table}`), {code: '42501'});
  }
});
