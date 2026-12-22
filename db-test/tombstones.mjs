import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {postgresDirectory, refuseDeletedProjects, seedProjects, tombstonedProjects} from '../src/server/directory.mjs';
import {migrate, migrations} from '../src/server/migrations.mjs';
import {application} from '../src/server/server.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const databases = [];
after(() => Promise.all(databases.map(db => db.drop())));
async function database(options) {
  const db = await freshDatabase({role: true});
  databases.push(db);
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, ...options});
  return db;
}
const credential = {reader: 'r'.repeat(32), writer: 'w'.repeat(32)};

test('with accounts on, a tombstoned id of the projects file is skipped by seeding and refused for credentials, with a warning that names it', async () => {
  const db = await database({accounts: true});
  const store = postgresStore(db.runtime());
  await db.admin.query("INSERT INTO envsync_project_tombstones(project_id) VALUES ('billing')");
  assert.deepEqual(await seedProjects(store, [{id: 'billing', organization: 'payments', workspace: 'core'}, {id: 'ledger', organization: 'payments', workspace: 'core'}]), ['ledger']);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_projects WHERE id = 'billing'")).rows[0].n, 0, 'it was not brought back');
  const directory = postgresDirectory(store);
  assert.equal(await directory.acceptsFileCredentials('billing'), false);
  assert.equal(await directory.acceptsFileCredentials('ledger'), true);
  const projects = new Map([['billing', credential], ['ledger', credential]]);
  const warnings = await refuseDeletedProjects(store, projects);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /project billing\b/);
  assert.deepEqual([...projects.keys()], ['ledger']);
});

test('in today\'s mode, a tombstoned id of the projects file is refused with a warning, and other projects still work', async () => {
  const db = await database({accounts: false});
  const store = postgresStore(db.runtime());
  assert.deepEqual(await tombstonedProjects(store, ['billing']), [], 'nothing deleted, nothing refused');
  await db.admin.query("INSERT INTO envsync_project_tombstones(project_id) VALUES ('billing')");
  const projects = new Map([['billing', credential], ['ledger', credential]]);
  const warnings = await refuseDeletedProjects(store, projects);
  assert.match(warnings.join('\n'), /project billing\b/);
  const server = application({projects, store, oidc: undefined, metricsToken: undefined});
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const ask = project => fetch(base + '/v1/projects/' + project + '/scans', {headers: {authorization: 'Bearer ' + credential.reader}});
    assert.equal((await ask('billing')).status, 401);
    assert.equal((await ask('ledger')).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('a database that has no tombstone table, or a role that may not read it, reports none instead of stopping the server', async () => {
  const db = await freshDatabase({role: true});
  databases.push(db);
  await migrate(db.admin, migrations.filter(step => step.version < 23), {runtimeRole: db.roleName});
  assert.deepEqual(await tombstonedProjects(postgresStore(db.runtime()), ['billing']), []);
  await migrate(db.admin, undefined);
  assert.deepEqual(await tombstonedProjects(postgresStore(db.runtime()), ['billing']), [], 'the table exists and the role has no grant on it');
});
