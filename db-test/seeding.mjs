import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {seedProjects} from '../src/server/directory.mjs';
import {seededOrganizationSchema} from '../src/server/directory-schema.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {ConfigError} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
});
after(() => db.drop());

const file = [
  {id: 'billing', organization: 'Acme', workspace: 'payments'},
  {id: 'ledger', organization: 'Acme', workspace: 'payments'},
  {id: 'site', organization: 'Acme', workspace: 'web'},
  {id: 'tools', organization: 'Other', workspace: 'default'},
];
const count = async table => (await db.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

test('each file project is seeded once into its organization and workspace, without credentials', async () => {
  assert.deepEqual(await seedProjects(store, file), ['billing', 'ledger', 'site', 'tools']);
  assert.equal(await count('envsync_organizations'), 2);
  assert.equal(await count('envsync_workspaces'), 3);
  const {rows} = await db.admin.query(`SELECT p.id, o.address, w.name AS workspace, p.restricted, p.accept_file_credentials
    FROM envsync_projects p JOIN envsync_organizations o ON o.id = p.organization_id JOIN envsync_workspaces w ON w.id = p.workspace_id ORDER BY p.id`);
  assert.deepEqual(rows.map(row => [row.id, row.address, row.workspace, row.restricted]),
    [['billing', 'acme', 'payments', false], ['ledger', 'acme', 'payments', false], ['site', 'acme', 'web', false], ['tools', 'other', 'default', false]]);
  assert.deepEqual(await seedProjects(store, file), [], 'a second run seeds nothing');
  assert.equal(await count('envsync_projects'), 4);
});

test('migrating again never restores a deleted or moved project', async () => {
  await db.admin.query("UPDATE envsync_seeded_projects SET deleted_at = now() WHERE file_project_id = 'ledger'");
  await db.admin.query("DELETE FROM envsync_projects WHERE id = 'ledger'");
  const {rows: [web]} = await db.admin.query("SELECT id, organization_id FROM envsync_workspaces WHERE name = 'web'");
  await db.admin.query("UPDATE envsync_projects SET workspace_id = $1, organization_id = $2 WHERE id = 'billing'", [web.id, web.organization_id]);
  assert.deepEqual(await seedProjects(store, file), []);
  assert.equal((await db.admin.query("SELECT 1 FROM envsync_projects WHERE id = 'ledger'")).rowCount, 0);
  assert.equal((await db.admin.query('SELECT workspace_id FROM envsync_projects WHERE id = $1', ['billing'])).rows[0].workspace_id, web.id);
  assert.equal(await count('envsync_workspaces'), 3, 'no workspace is recreated either');
});

test('a project added to the file later is seeded, and a clash with a dashboard project stops startup', async () => {
  assert.deepEqual(await seedProjects(store, [...file, {id: 'extra', organization: 'acme', workspace: 'web'}]), ['extra']);
  assert.equal(await count('envsync_organizations'), 2, 'the organization is found by its address, whatever the case');
  const {rows: [org]} = await db.admin.query("SELECT id, (SELECT id FROM envsync_workspaces WHERE name = 'web') AS workspace FROM envsync_organizations WHERE address = 'acme'");
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('dash', $1, $2, 'Dash')", [org.id, org.workspace]);
  await assert.rejects(seedProjects(store, [{id: 'dash', organization: 'Acme', workspace: 'web'}]), error =>
    error instanceof ConfigError && /Project dash .* made in the dashboard/.test(error.message));
});

test('servers seeding at once create each organization, workspace and project once', async () => {
  const fresh = await freshDatabase({role: true});
  try {
    await migrate(fresh.admin, undefined, {runtimeRole: fresh.roleName, accounts: true});
    const results = await Promise.all([1, 2, 3, 4].map(() => seedProjects(postgresStore(fresh.runtime()), file)));
    assert.deepEqual(results.flat().sort(), ['billing', 'ledger', 'site', 'tools']);
    assert.equal((await fresh.admin.query('SELECT count(*)::int AS n FROM envsync_organizations')).rows[0].n, 2);
  } finally {
    await fresh.drop();
  }
});

test('an organization a person made with the file\'s address never receives the file\'s projects', async () => {
  const fresh = await freshDatabase({role: true});
  try {
    await migrate(fresh.admin, undefined, {runtimeRole: fresh.roleName, accounts: true});
    const seedStore = postgresStore(fresh.runtime());
    await fresh.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('squatted', 'globex', 'Not Globex')");
    await assert.rejects(seedProjects(seedStore, [{id: 'globex-secret', organization: 'Globex', workspace: 'default'}]),
      error => error instanceof ConfigError && /Globex/.test(error.message) && /address globex/.test(error.message));
    assert.equal((await fresh.admin.query('SELECT count(*)::int AS n FROM envsync_projects')).rows[0].n, 0, 'nothing was placed in that organization');
    assert.equal((await fresh.admin.query('SELECT count(*)::int AS n FROM envsync_seeded_projects')).rows[0].n, 0, 'and the project is not recorded as seeded');
    assert.equal((await fresh.admin.query("SELECT count(*)::int AS n FROM envsync_workspaces WHERE organization_id = 'squatted'")).rows[0].n, 0);
  } finally {
    await fresh.drop();
  }
});

test('the file keeps filling the organization it made after its owner changes the address, and it is not another with the old one', async () => {
  const fresh = await freshDatabase({role: true});
  try {
    await migrate(fresh.admin, undefined, {runtimeRole: fresh.roleName, accounts: true});
    const seedStore = postgresStore(fresh.runtime());
    await seedProjects(seedStore, [{id: 'one', organization: 'Acme', workspace: 'a'}]);
    await fresh.admin.query("UPDATE envsync_organizations SET address = 'acme-renamed' WHERE address = 'acme'");
    assert.deepEqual(await seedProjects(seedStore, [{id: 'one', organization: 'Acme', workspace: 'a'}, {id: 'two', organization: 'Acme', workspace: 'a'}]), ['two']);
    assert.equal((await fresh.admin.query('SELECT count(*)::int AS n FROM envsync_organizations')).rows[0].n, 1);
    assert.equal((await fresh.admin.query("SELECT count(DISTINCT organization_id)::int AS n FROM envsync_projects")).rows[0].n, 1);
    // An organization seeded before the record existed is recorded again from its projects.
    await fresh.admin.query('DELETE FROM envsync_seeded_organizations');
    await fresh.admin.query(seededOrganizationSchema);
    assert.equal((await fresh.admin.query('SELECT count(*)::int AS n FROM envsync_seeded_organizations')).rows[0].n, 1);
  } finally {
    await fresh.drop();
  }
});
