import assert from 'node:assert/strict';
import test from 'node:test';
import {advance, bucketKey, memoryLimits, reserve, retryAfter} from '../src/server/limits.mjs';
import {postgresStore} from '../src/server/store.mjs';

const rule = {max: 3, window: 60, block: 120};

test('advance counts inside a window, blocks at the maximum, and never extends a block', () => {
  let row = advance(undefined, 0, rule);
  assert.deepEqual(row, {attempts: 1, windowStarted: 0, blockedUntil: null});
  row = advance(row, 1000, rule);
  row = advance(row, 2000, rule);
  assert.equal(row.attempts, 3);
  assert.equal(row.blockedUntil, 122000);
  assert.equal(retryAfter(row, 2000), 120);
  assert.equal(advance(row, 50000, rule), row);
  assert.equal(retryAfter(row, 121001), 1);
  assert.equal(retryAfter(row, 122000), 0);
});

test('a failure after the window ends starts a new count', () => {
  let row = advance(undefined, 0, rule);
  row = advance(row, 1000, rule);
  assert.deepEqual(advance(row, 60000, rule), {attempts: 1, windowStarted: 60000, blockedUntil: null});
  // An expired block is also forgotten.
  const blocked = {attempts: 3, windowStarted: 0, blockedUntil: 120000};
  assert.deepEqual(advance(blocked, 200000, rule), {attempts: 1, windowStarted: 200000, blockedUntil: null});
});

test('bucket names are fixed-length digests that hide their inputs', () => {
  const key = bucketKey('credential', 'billing', 'secret-token');
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key.includes('secret'), false);
  assert.notEqual(key, bucketKey('credential', 'billing', 'other-token'));
  assert.notEqual(bucketKey('a', 'bc'), bucketKey('ab', 'c'));
});

test('memory limits block, report Retry-After seconds, clear, and expire', async () => {
  let time = 0;
  const limits = memoryLimits({now: () => time});
  assert.equal(await limits.check('k'), 0);
  assert.equal(await limits.fail('k', rule), 0);
  assert.equal(await limits.fail('k', rule), 0);
  assert.equal(await limits.fail('k', rule), 120);
  assert.equal(await limits.check('k'), 120);
  assert.equal(await limits.check('other'), 0);
  time = 119500;
  assert.equal(await limits.check('k'), 1);
  time = 120000;
  assert.equal(await limits.check('k'), 0);
  await limits.fail('j', rule);
  await limits.clear('j');
  assert.equal(await limits.fail('j', rule), 0);
});

test('memory limits stay bounded', async () => {
  let time = 0;
  const limits = memoryLimits({now: () => time, capacity: 3});
  for (const key of ['a', 'b', 'c', 'd', 'e']) await limits.fail(key, rule);
  // Live entries were dropped oldest first, so the newest still count.
  await limits.fail('e', rule);
  assert.equal(await limits.fail('e', rule), 120);
  assert.equal(await limits.fail('a', rule), 0);
});

test('the PostgreSQL limit store locks the row, applies the shared rule and writes the result', async () => {
  const statements = [];
  const store = postgresStore({
    async connect() {
      return {
        async query(sql, args) {
          const text = sql.trim().split(/\s+/).slice(0, 2).join(' ');
          statements.push([text, args]);
          if (text === 'SELECT attempts,') return {rows: [{attempts: 2, windowStarted: 1000, blockedUntil: null, now: 2000}]};
          return {rows: []};
        },
        release() {},
      };
    },
  });
  assert.equal(await store.limits.fail('bucket', rule), 120);
  assert.deepEqual(statements.map(entry => entry[0]), ['BEGIN', 'INSERT INTO', 'SELECT attempts,', 'UPDATE envsync_limits', 'COMMIT']);
  assert.deepEqual(statements[3][1], ['bucket', 3, 1000, 122000]);
});

test('reserve counts an attempt on every bucket and forgive gives it back, but not once a bucket has blocked', async () => {
  const limits = memoryLimits();
  /** @type {[string, {max: number, window: number, block: number}][]} */
  const buckets = [['a', rule], ['b', {...rule, max: 2}]];
  assert.deepEqual(await reserve(limits, buckets), [0, 0]);
  assert.deepEqual(await reserve(limits, buckets), [0, 120], 'the second attempt reaches the smaller maximum');
  await limits.forgive('a');
  await limits.forgive('b');
  assert.equal(await limits.check('b'), 120, 'a blocked bucket stays blocked');
  assert.deepEqual(await reserve(limits, [['a', rule]]), [0], 'a was given one back, so it has counted only two');
  assert.deepEqual(await reserve(limits, [['a', rule]]), [120]);
});
