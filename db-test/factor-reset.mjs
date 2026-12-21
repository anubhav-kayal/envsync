import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresMembers} from '../src/server/org-members.mjs';
import {postgresPasskeys} from '../src/server/passkeys.mjs';
import {postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {softPasskey} from '../test/lib/soft-passkey.mjs';
import {freshDatabase} from './lib/database.mjs';

const origin = 'https://envsync.example.invalid';
const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
let db;
let members;
let factors;
let passkeys;
let sessions;
const sql = (text, args = []) => db.admin.query(text, args).then(result => result.rows);

before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const store = postgresStore(db.runtime());
  passkeys = postgresPasskeys(store, {origin});
  factors = postgresFactors(store, keyring, undefined, passkeys);
  members = postgresMembers(store);
  sessions = postgresSessions(store);
  for (const [id, name] of [['owner', 'Ola Owner'], ['admin', 'Ada Admin'], ['dev', 'Dev Member'], ['two', 'Tu Both'], ['boss', 'Bo Boss']]) {
    await sql('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [id, name, id + '@example.test']);
  }
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('acme', 'acme', 'Acme'), ('bolt', 'bolt', 'Bolt')");
  for (const [org, user, role] of [['acme', 'owner', 'owner'], ['acme', 'admin', 'administrator'], ['acme', 'dev', 'member'], ['acme', 'two', 'member'], ['bolt', 'boss', 'owner'], ['bolt', 'two', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [org, user, role]);
  }
});
after(() => db.drop());

/** Gives a person a passkey and an authenticator, recovery codes, a session and a second step waiting. */
async function withFactors(userId) {
  const options = await passkeys.beginRegistration(userId, {account: userId});
  await passkeys.finishRegistration(userId, softPasskey({origin}).register(options));
  await sql('INSERT INTO envsync_totp(user_id, secret) VALUES ($1, $2)', [userId, keyring.seal('x', {purpose: 'totp', scope: userId, name: 'secret'})]);
  await factors.recovery.regenerate(userId);
  const token = await sessions.create(userId, {});
  await factors.secondStep.start(userId);
  return token;
}
const left = async userId => (await sql(`SELECT (SELECT count(*)::int FROM envsync_totp WHERE user_id = $1) AS totp, (SELECT count(*)::int FROM envsync_passkeys WHERE user_id = $1) AS passkeys,
  (SELECT count(*)::int FROM envsync_recovery_codes WHERE user_id = $1) AS codes, (SELECT count(*)::int FROM envsync_sessions WHERE user_id = $1) AS sessions,
  (SELECT count(*)::int FROM envsync_challenges WHERE user_id = $1) AS waiting, (SELECT has_factor FROM envsync_users WHERE id = $1) AS has`, [userId]))[0];

test('the owner resets a member who belongs only here: every factor, code, waiting step and session goes, in the records of both', async () => {
  await withFactors('dev');
  assert.deepEqual(await left('dev'), {totp: 1, passkeys: 1, codes: 8, sessions: 1, waiting: 1, has: true});
  assert.deepEqual(await members.resetFactors('owner', 'acme', 'dev', '203.0.113.7'), {decision: 'allow'});
  assert.deepEqual(await left('dev'), {totp: 0, passkeys: 0, codes: 0, sessions: 0, waiting: 0, has: false});
  const [org] = await sql("SELECT actor_id, detail, address FROM envsync_activity WHERE organization_id = 'acme' AND action = 'member.factors_reset'");
  assert.deepEqual([org.actor_id, org.detail, org.address], ['owner', {user: 'dev'}, '203.0.113.7']);
  const [own] = await sql("SELECT user_id, actor_id, detail FROM envsync_activity WHERE organization_id IS NULL AND action = 'factors.reset'");
  assert.deepEqual([own.user_id, own.actor_id, own.detail], ['dev', 'owner', {organization: 'Acme'}]);
});

test('an owner cannot reset someone who belongs elsewhere, and nothing is touched', async () => {
  await withFactors('two');
  assert.deepEqual(await members.resetFactors('owner', 'acme', 'two'), {problem: 'elsewhere'});
  assert.deepEqual(await left('two'), {totp: 1, passkeys: 1, codes: 8, sessions: 1, waiting: 1, has: true});
  assert.deepEqual(await sql("SELECT 1 FROM envsync_activity WHERE action IN ('member.factors_reset', 'factors.reset') AND user_id = 'two'"), []);
});

test('only the owner may reset, and a stranger, oneself, a non-member and a person with no factor are refused', async () => {
  await withFactors('admin');
  assert.deepEqual(await members.resetFactors('admin', 'acme', 'dev'), {decision: 'forbid'});
  assert.deepEqual(await members.resetFactors('boss', 'acme', 'admin'), {decision: 'hide'});
  assert.deepEqual(await members.resetFactors('owner', 'acme', 'owner'), {problem: 'self'});
  assert.deepEqual(await members.resetFactors('owner', 'acme', 'boss'), {problem: 'target'});
  assert.deepEqual(await members.resetFactors('owner', 'acme', 'dev'), {problem: 'none'}, 'dev was reset already');
  assert.equal((await left('admin')).passkeys, 1);
});

test('the security record is read by its person only', async () => {
  const pool = db.runtime();
  const read = async userId => {
    const client = await pool.connect();
    try {
      await client.query("SELECT set_config('envsync.user', $1, false)", [userId]);
      return (await client.query('SELECT action FROM envsync_activity WHERE organization_id IS NULL AND project IS NULL')).rows.map(row => row.action);
    } finally {
      client.release(true);
    }
  };
  // The person's own record now also holds the factor they added and the recovery codes made with it (the plan changes
  // what the record holds here); what matters is that only they can read it.
  assert.deepEqual((await read('dev')).toSorted(), ['factor.added', 'factors.reset', 'recovery.renewed']);
  assert.deepEqual(await read('owner'), []);
  await pool.end();
});
