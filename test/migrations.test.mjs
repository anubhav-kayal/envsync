import assert from 'node:assert/strict';
import test from 'node:test';
import {migrate, migrations} from '../src/server/migrations.mjs';
import {isolation, schema} from '../src/server/store.mjs';

function fakePool({applied = [], failOn} = {}) {
  const calls = [];
  const state = {applied: new Set(applied), released: undefined, ended: false};
  return {
    calls, state,
    async connect() {
      return {
        async query(sql, args) {
          const text = sql.trim().replace(/\s+/g, ' ');
          calls.push(text.split(' ').slice(0, 3).join(' '));
          if (failOn && text.includes(failOn)) throw new Error('step failed');
          if (text.startsWith('SELECT version')) return {rows: [...state.applied].map(version => ({version}))};
          if (text.startsWith('INSERT INTO envsync_migrations')) state.applied.add(args[0]);
          return {rows: []};
        },
        release(error) { state.released = error ?? false; },
      };
    },
  };
}

test('migration one is the existing schema and isolation, unchanged', () => {
  assert.equal(migrations[0].version, 1);
  assert.equal(migrations[0].sql, schema + isolation);
  assert.deepEqual(migrations.map(step => step.version), migrations.map((_, index) => index + 1));
});

test('migrate takes the lock without a time limit, applies each step once, and unlocks', async () => {
  const pool = fakePool();
  const steps = [{version: 2, name: 'second', sql: 'SELECT 2'}, {version: 1, name: 'first', sql: 'SELECT 1'}];
  assert.deepEqual(await migrate(pool, steps), [1, 2]);
  assert.deepEqual(pool.calls.slice(0, 2), ['SET statement_timeout =', 'SELECT pg_advisory_lock($1)']);
  assert.equal(pool.calls.filter(call => call === 'BEGIN').length, 2);
  assert.equal(pool.calls.filter(call => call === 'COMMIT').length, 2);
  assert.equal(pool.calls.at(-1), 'SELECT pg_advisory_unlock($1)');
  assert.equal(pool.state.released, false);
  assert.deepEqual(await migrate(pool, steps), []);
});

test('a failed step rolls back, is not recorded, and still releases the lock', async () => {
  const pool = fakePool({failOn: 'BROKEN'});
  const steps = [{version: 1, name: 'first', sql: 'SELECT 1'}, {version: 2, name: 'second', sql: 'BROKEN'}];
  await assert.rejects(migrate(pool, steps), /step failed/);
  assert.deepEqual([...pool.state.applied], [1]);
  assert(pool.calls.includes('ROLLBACK'));
  assert.equal(pool.calls.at(-1), 'SELECT pg_advisory_unlock($1)');
});

test('already applied steps are skipped', async () => {
  const pool = fakePool({applied: [1]});
  assert.deepEqual(await migrate(pool, [{version: 1, name: 'first', sql: 'SELECT 1'}]), []);
  assert.equal(pool.calls.includes('BEGIN'), false);
});
