import assert from 'node:assert/strict';
import test from 'node:test';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';

test('project queries use a transaction-local scope and release their connection', async () => {
  const queries = [];
  let released = false;
  const store = postgresStore({
    async connect() {
      return {
        async query(sql, args) {
          queries.push([sql.trim().split(/\s+/)[0], args]);
          return {rows: [{payload: {checked: true}}]};
        },
        release() { released = true; },
      };
    },
  });
  assert.deepEqual(await store.get('billing', 'scan'), {checked: true});
  assert.deepEqual(queries, [
    ['BEGIN', undefined],
    ['SELECT', ['billing']],
    ['SELECT', ['billing', 'scan']],
    ['COMMIT', undefined],
  ]);
  assert.equal(released, true);
});

test('a failed scoped query rolls back before returning the client', async () => {
  const calls = [];
  const store = postgresStore({
    async connect() {
      return {
        async query(sql) {
          calls.push(sql.trim().split(/\s+/)[0]);
          if (sql.includes('FROM envsync_scans')) throw new Error('database unavailable');
        },
        release(error) { calls.push(error ? 'discard' : 'release'); },
      };
    },
  });
  await assert.rejects(store.get('billing', 'scan'), /database unavailable/);
  assert.deepEqual(calls, ['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK', 'release']);
});

test('isolation verification rejects table owner and role bypass', async () => {
  for (const [isolated, bypass] of [[true, true], [false, false]]) {
    await assert.rejects(verifyRestrictedRole({
      async query(sql) {
        return {rows: [sql.includes('current_user') ? {role: 'runtime', isolated} : {bypass}]};
      },
    }), /bypasses row isolation/);
  }
  await verifyRestrictedRole({
    async query(sql) {
      return {rows: [sql.includes('current_user') ? {role: 'runtime', isolated: true} : {bypass: false}]};
    },
  });
});
