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

function recordingPool({failOn} = {}) {
  const calls = [];
  const state = {released: undefined};
  return {
    calls, state,
    async connect() {
      return {
        async query(sql, args) {
          calls.push([sql.trim().split(/\s+/)[0], args]);
          if (failOn && sql.includes(failOn)) throw new Error('work failed');
          return {rows: []};
        },
        release(error) { state.released = error ?? false; },
      };
    },
  };
}

test('within sets every setting transaction-locally, then runs the work and commits', async () => {
  const pool = recordingPool();
  const store = postgresStore(pool);
  const result = await store.within({'envsync.organization': 'org-1', 'envsync.user': 'u-1'}, async client => {
    await client.query('SELECT 1');
    await client.query('SELECT 2');
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(pool.calls, [
    ['BEGIN', undefined],
    ['SELECT', ['envsync.organization', 'org-1']],
    ['SELECT', ['envsync.user', 'u-1']],
    ['SELECT', undefined],
    ['SELECT', undefined],
    ['COMMIT', undefined],
  ]);
  assert.equal(pool.state.released, false);
});

test('within rolls back when the work fails and rejects unsafe setting names before connecting', async () => {
  const pool = recordingPool({failOn: 'EXPLODE'});
  const store = postgresStore(pool);
  await assert.rejects(store.within({'envsync.project': 'p'}, client => client.query('EXPLODE')), /work failed/);
  assert.deepEqual(pool.calls.map(call => call[0]), ['BEGIN', 'SELECT', 'EXPLODE', 'ROLLBACK']);
  assert.equal(pool.state.released, false);
  const untouched = recordingPool();
  await assert.rejects(postgresStore(untouched).within({'search_path': 'x'}, async () => {}), /Invalid database setting/);
  await assert.rejects(postgresStore(untouched).within({'envsync.a; DROP': 'x'}, async () => {}), /Invalid database setting/);
  assert.deepEqual(untouched.calls, []);
});

test('the isolation table list drives the policies and the verification query', async () => {
  const {isolation, isolatedTables} = await import('../src/server/store.mjs');
  // Tables with their own policies (custom) are covered by their migration and the db-test suite.
  const generated = isolatedTables.filter(entry => entry.since === 1);
  for (const {table, policy} of generated) {
    assert(isolation.includes('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY;'));
    assert(isolation.includes('CREATE POLICY ' + policy + ' ON ' + table));
  }
  assert.equal(isolation.match(/CREATE POLICY/g).length, generated.length);
  let seen;
  await verifyRestrictedRole({
    async query(sql, args) {
      if (sql.includes('current_user')) seen = args;
      return {rows: [sql.includes('current_user') ? {role: 'runtime', isolated: true} : {bypass: false}]};
    },
  });
  assert.deepEqual(seen, [isolatedTables.map(entry => entry.table), isolatedTables.length]);
});

test('cleanup runs one maintenance transaction per table, with no project filter', async () => {
  const statements = [];
  const store = postgresStore({
    async connect() {
      return {
        async query(sql, args) {
          statements.push([sql.trim().split(/\s+/).slice(0, 4).join(' '), args]);
          return {rowCount: 3, rows: []};
        },
        release() {},
      };
    },
  });
  assert.deepEqual(await store.cleanup(), {envsync_scans: 3, envsync_inventory: 3, envsync_deployments: 3, envsync_activity: 3});
  const scopes = statements.filter(([sql]) => sql.startsWith('SELECT set_config'));
  assert.equal(scopes.length, 4);
  for (const [sql, args] of scopes) assert.deepEqual(args, ['envsync.maintenance', 'on'], sql);
  assert.deepEqual(statements.filter(([sql]) => sql.startsWith('DELETE')).map(([sql]) => sql.split(' ')[2]),
    ['envsync_scans', 'envsync_inventory', 'envsync_deployments', 'envsync_activity']);
});
