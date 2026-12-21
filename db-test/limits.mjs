import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {bucketKey, rules} from '../src/server/limits.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName});
  store = postgresStore(db.runtime());
});
after(() => db.drop());

const rule = {max: 5, window: 60, block: 30};

test('parallel failures are all counted and the bucket blocks at the maximum', async () => {
  const key = bucketKey('test', 'parallel');
  const results = await Promise.all(Array.from({length: 8}, () => store.limits.fail(key, rule)));
  assert.equal(results.filter(seconds => seconds > 0).length, 4, 'attempts 5 to 8 see a block');
  const {rows} = await db.admin.query('SELECT attempts, blocked_until IS NOT NULL AS blocked FROM envsync_limits WHERE bucket = $1', [key]);
  assert.equal(rows[0].blocked, true);
  assert.ok(rows[0].attempts >= 5);
  const wait = await store.limits.check(key);
  assert.ok(wait > 0 && wait <= 30, String(wait));
});

test('a block survives a new store and a new connection pool', async () => {
  const key = bucketKey('test', 'restart');
  for (let index = 0; index < 5; index++) await store.limits.fail(key, rule);
  const again = postgresStore(db.runtime());
  assert.ok(await again.limits.check(key) > 0);
});

test('clear opens the bucket, and unrelated buckets are unaffected', async () => {
  const key = bucketKey('test', 'clear');
  for (let index = 0; index < 5; index++) await store.limits.fail(key, rule);
  assert.ok(await store.limits.check(key) > 0);
  assert.equal(await store.limits.check(bucketKey('test', 'bystander')), 0);
  await store.limits.clear(key);
  assert.equal(await store.limits.check(key), 0);
});

test('a short window forgets old failures', async () => {
  const key = bucketKey('test', 'window');
  const short = {max: 2, window: 1, block: 1};
  assert.equal(await store.limits.fail(key, short), 0);
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(await store.limits.fail(key, short), 0, 'the old failure fell out of the window');
});

test('prune removes only stale unblocked rows', async () => {
  const stale = bucketKey('test', 'stale');
  const blocked = bucketKey('test', 'still-blocked');
  await db.admin.query(`INSERT INTO envsync_limits(bucket, window_started, attempts, blocked_until) VALUES
    ($1, now() - interval '2 days', 1, NULL), ($2, now() - interval '2 days', 20, now() + interval '1 hour')`, [stale, blocked]);
  await store.limits.prune();
  const {rows} = await db.admin.query('SELECT bucket FROM envsync_limits WHERE bucket = ANY ($1)', [[stale, blocked]]);
  assert.deepEqual(rows.map(row => row.bucket), [blocked]);
});

test('the rules are consistent with pruning and block lengths', () => {
  for (const rule of Object.values(rules)) assert.ok(rule.window <= 86400 && rule.block > 0 && rule.max > 1);
});

test('prune removes a large backlog in bounded batches and uses the rule lifetime', async () => {
  await db.admin.query("DELETE FROM envsync_limits");
  await db.admin.query(`INSERT INTO envsync_limits(bucket, window_started, attempts)
    SELECT 'old-' || n, now() - interval '2 hours', 1 FROM generate_series(1, 2500) n`);
  await db.admin.query(`INSERT INTO envsync_limits(bucket, window_started, attempts)
    SELECT 'new-' || n, now() - interval '5 minutes', 1 FROM generate_series(1, 10) n`);
  assert.equal(await store.limits.prune(1000), 2500);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_limits')).rows[0].n, 10);
});

test('prune finishes under a short statement timeout where one big delete would not', async () => {
  await db.admin.query("DELETE FROM envsync_limits");
  await db.admin.query(`INSERT INTO envsync_limits(bucket, window_started, attempts)
    SELECT md5(n::text) || repeat('x', 200), now() - interval '3 days', 1 FROM generate_series(1, 200000) n`);
  const tight = postgresStore(db.runtime({statement_timeout: 300}));
  await tight.limits.prune(1000, 1000);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_limits')).rows[0].n, 0);
});

test('forgive gives back one counted attempt and leaves a blocked bucket alone', async () => {
  const key = bucketKey('test', 'forgive');
  const rule = {max: 3, window: 60, block: 120};
  await store.limits.fail(key, rule);
  await store.limits.fail(key, rule);
  await store.limits.forgive(key);
  assert.equal(await store.limits.fail(key, rule), 0, 'two counted, one given back, one more makes two');
  assert.ok(await store.limits.fail(key, rule) > 0, 'the third attempt blocks');
  await store.limits.forgive(key);
  assert.ok(await store.limits.check(key) > 0);
});
