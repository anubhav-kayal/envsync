import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {handoffLimit, postgresHandoffs, tokenDigest} from '../src/server/handoffs.mjs';
import {requireIsolation, startupProblems} from '../src/server/startup.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let handoffs;
const sealed = 'c2VhbGVkLXBheWxvYWQtZm9yLXRoZS10ZXN0LW9ubHk';
const input = (extra = {}) => ({payload: sealed, lifetime: 3600, singleOpen: false, ...extra});
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  handoffs = postgresHandoffs(store);
  for (const [id, name] of [['u-ola', 'Ola Owner'], ['u-ben', 'Ben Other']]) {
    await db.admin.query('INSERT INTO envsync_users(id, name) VALUES ($1, $2)', [id, name]);
  }
});
after(() => db.drop());

test('the restricted role passes the accounts isolation and startup checks with the handoffs table', async () => {
  await requireIsolation(db.runtime(), {accounts: true});
  assert.deepEqual(await startupProblems(db.runtime(), undefined, {accounts: true}), []);
});

test('a handoff stores a digest and ciphertext only, and the token is not in the database', async () => {
  const {item} = await handoffs.create('u-ola', input());
  const {rows} = await db.admin.query('SELECT * FROM envsync_handoffs WHERE id = $1', [item.id]);
  assert.equal(rows[0].digest, tokenDigest(item.token));
  assert.equal(JSON.stringify(rows).includes(item.token), false);
  assert.equal(rows[0].payload, sealed);
  const activity = JSON.stringify((await db.admin.query("SELECT * FROM envsync_activity WHERE action = 'handoff.created'")).rows);
  assert.equal(activity.includes(item.token) || activity.includes(sealed), false, 'activity holds neither');
});

test('a handoff made with an access key records the key beside the person, and one made by hand names no key', async () => {
  const withKey = await handoffs.create('u-ola', input(), {id: 'key-1', name: 'Deploy laptop'});
  const by = await handoffs.create('u-ola', input());
  const row = async id => (await db.admin.query("SELECT actor_kind, actor_label, detail FROM envsync_activity WHERE action = 'handoff.created' AND subject_id = $1", [id])).rows[0];
  const keyed = await row(withKey.item.id);
  assert.equal(keyed.actor_kind, 'person');
  assert.equal(keyed.actor_label, 'Ola Owner');
  assert.deepEqual(keyed.detail.key, {id: 'key-1', name: 'Deploy laptop'});
  assert.equal('key' in (await row(by.item.id)).detail, false);
});

test('a single-open handoff opens once under concurrency, and the payload is erased', async () => {
  const {item} = await handoffs.create('u-ola', input({singleOpen: true}));
  const results = await Promise.all(Array.from({length: 12}, () => handoffs.open(item.token)));
  assert.equal(results.filter(result => result.state === 'ready').length, 1);
  assert.equal(results.filter(result => result.state === 'opened').length, 11);
  assert.equal((await db.admin.query('SELECT payload FROM envsync_handoffs WHERE id = $1', [item.id])).rows[0].payload, null);
  assert.deepEqual(await handoffs.status(item.token), {state: 'opened'});
});

test('a handoff that is not single-open opens again until it expires', async () => {
  const {item} = await handoffs.create('u-ola', input());
  assert.equal((await handoffs.status(item.token)).state, 'ready');
  assert.equal((await handoffs.open(item.token)).payload, sealed);
  assert.equal((await handoffs.open(item.token)).payload, sealed);
});

test('a single-open handoff that was opened and then expired still says it was opened', async () => {
  const {item} = await handoffs.create('u-ola', input({singleOpen: true}));
  assert.equal((await handoffs.open(item.token)).state, 'ready');
  await db.admin.query("UPDATE envsync_handoffs SET expires_at = now() - interval '1 minute' WHERE id = $1", [item.id]);
  assert.deepEqual(await handoffs.status(item.token), {state: 'opened'});
});

test('expired, withdrawn, opened and unknown read differently, and expiry erases the payload', async () => {
  const expired = (await handoffs.create('u-ola', input())).item;
  const withdrawn = (await handoffs.create('u-ola', input())).item;
  await handoffs.withdraw('u-ola', withdrawn.id);
  await db.admin.query("UPDATE envsync_handoffs SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  assert.deepEqual(await handoffs.open(expired.token), {state: 'expired'});
  assert.equal((await db.admin.query('SELECT payload FROM envsync_handoffs WHERE id = $1', [expired.id])).rows[0].payload, null);
  assert.deepEqual(await handoffs.open(withdrawn.token), {state: 'withdrawn'});
  assert.deepEqual(await handoffs.open('hand-' + 'A'.repeat(22)), {state: 'unknown'});
  const states = (await handoffs.list('u-ola')).map(row => row.state);
  assert(states.includes('expired') && states.includes('withdrawn') && states.includes('ready'));
});

test('only its creator can withdraw a handoff, and another person is told it does not exist', async () => {
  const {item} = await handoffs.create('u-ola', input());
  assert.deepEqual(await handoffs.withdraw('u-ben', item.id), {decision: 'hide'});
  assert.equal((await handoffs.status(item.token)).state, 'ready');
  assert.deepEqual(await handoffs.list('u-ben'), []);
  assert.deepEqual(await handoffs.withdraw('u-ola', item.id), {decision: 'allow'});
  assert.deepEqual(await handoffs.withdraw('u-ola', item.id), {decision: 'allow'}, 'again is not an error');
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_activity WHERE action = 'handoff.withdrawn' AND subject_id = $1", [item.id])).rows[0].n, 1);
});

test('the sweep erases expired payloads and removes a marker a week after expiry, and no scope reads any row', async () => {
  const a = (await handoffs.create('u-ola', input())).item;
  const b = (await handoffs.create('u-ola', input())).item;
  await db.admin.query("UPDATE envsync_handoffs SET expires_at = now() - interval '1 hour' WHERE id = $1", [a.id]);
  await db.admin.query("UPDATE envsync_handoffs SET expires_at = now() - interval '8 days' WHERE id = $1", [b.id]);
  await handoffs.sweep();
  const rows = (await db.admin.query('SELECT id, payload FROM envsync_handoffs WHERE id = ANY($1)', [[a.id, b.id]])).rows;
  assert.deepEqual(rows, [{id: a.id, payload: null}]);
  assert.equal((await store.within({}, client => client.query('SELECT 1 FROM envsync_handoffs'))).rowCount, 0);
  assert.equal((await store.within({'envsync.user': 'u-ben'}, client => client.query('SELECT 1 FROM envsync_handoffs'))).rowCount, 0);
  assert.equal((await store.within({'envsync.handoffs': 'sweep'}, client => client.query('SELECT 1 FROM envsync_handoffs WHERE payload IS NOT NULL'))).rowCount, 0, 'the sweep scope never sees a live payload');
});

test('a person has at most the limit of live handoffs, and one made without an account is seen only by its token', async () => {
  const quota = await freshDatabase({role: true});
  try {
    await migrate(quota.admin, undefined, {runtimeRole: quota.roleName, accounts: true});
    await quota.admin.query("INSERT INTO envsync_users(id, name) VALUES ('u-q', 'Quin Quota')");
    const data = postgresHandoffs(postgresStore(quota.runtime()));
    for (let index = 0; index < handoffLimit; index++) assert.ok((await data.create('u-q', input())).item);
    assert.deepEqual(await data.create('u-q', input()), {problem: 'limit'});
    const anonymous = (await data.create(null, input({singleOpen: true}))).item;
    assert.equal((await data.open(anonymous.token)).state, 'ready');
    assert.equal((await data.status(anonymous.token)).state, 'opened');
    assert.deepEqual(await data.list('u-q').then(rows => rows.some(row => row.id === anonymous.id)), false);
  } finally {
    await quota.drop();
  }
});
