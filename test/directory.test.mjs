import assert from 'node:assert/strict';
import test from 'node:test';
import {addressOf, seedProjects} from '../src/server/directory.mjs';
import {ConfigError} from '../src/server/migrations.mjs';

/** A store whose client remembers which statements ran, for projects that are already seeded or clash. */
function fakeStore({seeded = [], taken = [], tombstoned = []} = {}) {
  const log = [];
  const client = {
    async query(sql, args = []) {
      log.push(sql.trim().split(/\s+/).slice(0, 4).join(' ') + ' ' + (args[0] ?? ''));
      if (sql.includes('FROM envsync_project_tombstones')) return {rowCount: tombstoned.includes(args[0]) ? 1 : 0, rows: []};
      if (sql.includes('FROM envsync_seeded_projects')) return {rowCount: seeded.includes(args[0]) ? 1 : 0, rows: []};
      if (sql.includes('FROM envsync_projects')) return {rowCount: taken.includes(args[0]) ? 1 : 0, rows: []};
      return {rowCount: 1, rows: [{id: 'row'}]};
    },
  };
  return {log, store: {within: async (settings, work) => { log.push(JSON.stringify(settings)); return work(client); }}};
}

test('organization addresses are the lower-case name', () => {
  assert.equal(addressOf(' Acme-Corp '), 'acme-corp');
  assert.equal(addressOf('Acme Payments Ltd.'), 'acme-payments-ltd.', 'a name with spaces still makes a valid address');
  assert.equal(addressOf('!!!'), 'organization');
});

test('seeding runs under the seed scope and skips a project that was seeded before', async () => {
  const {log, store} = fakeStore({seeded: ['billing']});
  const result = await seedProjects(store, [
    {id: 'billing', organization: 'Acme', workspace: 'payments'},
    {id: 'site', organization: 'Acme', workspace: 'web'},
  ]);
  assert.deepEqual(result, ['site']);
  assert.equal(log[0], '{"envsync.seed":"on"}');
  assert.ok(log.some(line => line.startsWith('INSERT INTO envsync_seeded_projects(file_project_id) VALUES site')));
  assert.equal(log.some(line => line.startsWith('INSERT INTO envsync_projects') && line.endsWith('billing')), false);
});

test('a file id that a dashboard project already uses is a configuration error', async () => {
  const {store} = fakeStore({taken: ['site']});
  await assert.rejects(seedProjects(store, [{id: 'site', organization: 'Acme', workspace: 'web'}]), ConfigError);
});

test('a project whose id has a tombstone is not seeded again', async () => {
  const {log, store} = fakeStore({tombstoned: ['billing']});
  assert.deepEqual(await seedProjects(store, [{id: 'billing', organization: 'Acme', workspace: 'payments'}, {id: 'site', organization: 'Acme', workspace: 'web'}]), ['site']);
  assert.equal(log.some(line => line.startsWith('INSERT INTO envsync_projects') && line.endsWith('billing')), false);
});

test('a runtime role that cannot read the deleted-project records warns once per check, and a missing table is silent', async () => {
  const {tombstonedProjects} = await import('../src/server/directory.mjs');
  const failing = code => ({within: async () => { throw Object.assign(new Error('x'), {code}); }});
  const lines = [];
  const original = console.error;
  console.error = line => lines.push(line);
  try {
    assert.deepEqual(await tombstonedProjects(failing('42P01'), ['a']), []);
    assert.deepEqual(lines, []);
    assert.deepEqual(await tombstonedProjects(failing('42501'), ['a']), []);
  } finally {
    console.error = original;
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /cannot read deleted-project records.*ENVSYNC_RUNTIME_ROLE/);
  await assert.rejects(tombstonedProjects(failing('08006'), ['a']));
});
