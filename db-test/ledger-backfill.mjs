import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {migrate, migrations} from '../src/server/migrations.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
after(() => db?.drop());

const row = (organization, action, subject, project = null) => db.admin.query(`INSERT INTO envsync_activity(organization_id, project, actor_kind, actor_id, actor_label, action, subject_kind, subject_id)
  VALUES ($1, $2, 'person', 'u-ola', 'Ola Owner', $3, 'project', $4) RETURNING id`, [organization, project, action, subject]).then(({rows}) => rows[0].id);
const projectOf = async id => (await db.admin.query('SELECT project FROM envsync_activity WHERE id = $1', [id])).rows[0].project;

test('older organization rows about a project get their project ledger entry, once, and only where it belongs', async () => {
  db = await freshDatabase();
  const through = version => migrations.filter(step => step.version <= version);
  await migrate(db.admin, through(21));
  await db.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('org', 'org', 'Org'), ('elsewhere', 'elsewhere', 'Elsewhere')");
  await db.admin.query("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w', 'org', 'payments')");
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('billing', 'org', 'w', 'Billing')");
  const older = await row('org', 'project.renamed', 'billing');
  const gone = await row('org', 'project.deleted', 'billing');
  const removed = await row('org', 'project.created', 'removed');
  const foreign = await row('elsewhere', 'project.created', 'billing');
  const ready = await row('org', 'project.created', 'billing', 'billing');
  assert.deepEqual(await migrate(db.admin, through(22)), [22]);
  assert.equal(await projectOf(older), 'billing', 'the older row now shows in the project ledger');
  assert.equal(await projectOf(gone), null, 'a deletion record carries no project');
  assert.equal(await projectOf(removed), null, 'a project that no longer exists has no ledger to show it in');
  assert.equal(await projectOf(foreign), null, 'another organization\'s row is not attached to this one\'s project');
  assert.equal(await projectOf(ready), 'billing');
  const snapshot = JSON.stringify((await db.admin.query('SELECT * FROM envsync_activity ORDER BY id')).rows);
  await db.admin.query('DELETE FROM envsync_migrations WHERE version = 22');
  assert.deepEqual(await migrate(db.admin, through(22)), [22], 'it can run again');
  assert.equal(JSON.stringify((await db.admin.query('SELECT * FROM envsync_activity ORDER BY id')).rows), snapshot, 'and changes nothing the second time');
});
