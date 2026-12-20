import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresKeys} from '../src/server/access-keys.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresMembers} from '../src/server/org-members.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let members;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  members = postgresMembers(postgresStore(db.runtime()));
  for (const name of ['owner', 'admin', 'admin2', 'ann', 'bob', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());

/** A fresh organization: owner, two administrators and two members, one of them in a workspace. */
async function company() {
  const id = 'org' + ++n;
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['admin2', 'administrator'], ['ann', 'member'], ['bob', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, 'w')", ['w' + id, id]);
  await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, 'ann', 'maintainer')", ['w' + id, id]);
  return id;
}
const rolesIn = id => db.admin.query('SELECT user_id, role FROM envsync_members WHERE organization_id = $1 ORDER BY user_id', [id]).then(result => Object.fromEntries(result.rows.map(row => [row.user_id, row.role])));
const events = id => db.admin.query("SELECT action, detail FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'member.%' ORDER BY id", [id]).then(result => result.rows);

test('owner and administrators see the people, with their names and addresses, owner first', async () => {
  const id = await company();
  const seen = await members.list('admin', id);
  assert.deepEqual(seen.items.map(item => [item.userId, item.role]), [['owner', 'owner'], ['admin', 'administrator'], ['admin2', 'administrator'], ['ann', 'member'], ['bob', 'member']]);
  assert.equal(seen.items[0].email, 'owner@example.test');
  assert.equal(seen.items[1].name, 'ADMIN');
  assert.deepEqual(await members.list('ann', id), {decision: 'forbid'});
  assert.deepEqual(await members.list('stranger', id), {decision: 'hide'});
});

test('administrators manage members, and only the owner manages administrators', async () => {
  const id = await company();
  assert.deepEqual(await members.setRole('admin', id, 'ann', 'administrator'), {decision: 'forbid'}, 'an administrator cannot make one');
  assert.deepEqual(await members.setRole('admin', id, 'admin2', 'member'), {decision: 'forbid'}, 'nor demote one');
  assert.deepEqual(await members.remove('admin', id, 'admin2'), {decision: 'forbid'}, 'nor remove one');
  assert.deepEqual(await members.setRole('ann', id, 'bob', 'administrator'), {decision: 'forbid'});
  assert.deepEqual(await members.setRole('stranger', id, 'bob', 'administrator'), {decision: 'hide'});
  assert.deepEqual(await members.setRole('owner', id, 'ann', 'administrator'), {decision: 'allow'});
  assert.deepEqual(await members.setRole('owner', id, 'admin2', 'member'), {decision: 'allow'});
  assert.deepEqual(await rolesIn(id), {admin: 'administrator', admin2: 'member', ann: 'administrator', bob: 'member', owner: 'owner'});
  assert.deepEqual(await members.remove('admin', id, 'bob'), {decision: 'allow'});
  assert.deepEqual(await events(id), [
    {action: 'member.role_changed', detail: {user: 'ann', from: 'member', to: 'administrator'}},
    {action: 'member.role_changed', detail: {user: 'admin2', from: 'administrator', to: 'member'}},
    {action: 'member.removed', detail: {user: 'bob', role: 'member'}},
  ]);
});

test('the owner is changed only by a transfer, and nobody removes themselves or the owner', async () => {
  const id = await company();
  assert.deepEqual(await members.setRole('owner', id, 'owner', 'member'), {problem: 'owner'});
  assert.deepEqual(await members.setRole('admin', id, 'owner', 'member'), {problem: 'owner'});
  assert.deepEqual(await members.remove('admin', id, 'owner'), {problem: 'owner'});
  assert.deepEqual(await members.remove('admin', id, 'admin'), {problem: 'self'});
  assert.deepEqual(await members.setRole('admin', id, 'nobody', 'member'), {problem: 'target'});
  assert.deepEqual(await members.remove('admin', id, 'stranger'), {problem: 'target'}, 'a person outside is not a target');
  assert.equal((await rolesIn(id)).owner, 'owner');
});

test('removing a member takes their workspace places with them', async () => {
  const id = await company();
  assert.deepEqual(await members.remove('owner', id, 'ann'), {decision: 'allow'});
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_workspace_members WHERE organization_id = $1', [id])).rows[0].n, 0);
});

test('anyone but the owner may leave, and then sees nothing of the organization', async () => {
  const id = await company();
  assert.deepEqual(await members.leave('owner', id), {problem: 'owner'});
  assert.deepEqual(await members.leave('stranger', id), {decision: 'hide'});
  assert.deepEqual(await members.leave('ann', id), {decision: 'allow'});
  assert.deepEqual(await members.leave('admin', id), {decision: 'allow'});
  assert.deepEqual(await members.leave('ann', id), {decision: 'hide'}, 'already gone');
  assert.deepEqual(await members.list('ann', id), {decision: 'hide'});
  assert.deepEqual((await events(id)).map(row => row.action), ['member.left', 'member.left']);
});

test('a person demoted while a change is under way cannot finish it afterwards', async () => {
  for (let round = 0; round < 5; round++) {
    const id = await company();
    await Promise.all([
      members.setRole('owner', id, 'admin', 'member'),
      members.setRole('admin', id, 'ann', 'member'),
      members.remove('admin', id, 'bob'),
    ]);
    const {rows} = await db.admin.query("SELECT actor_id, action, detail FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'member.%' ORDER BY id", [id]);
    const demoted = rows.findIndex(row => row.detail.user === 'admin');
    assert.ok(demoted >= 0, 'the owner demoted the administrator');
    assert.deepEqual(rows.slice(demoted + 1).filter(row => row.actor_id === 'admin'), [], 'no change by the demoted administrator was recorded after the demotion');
  }
});

test('removing a member with revokeKeys revokes the service keys they made, and no one else\'s', async () => {
  const id = await company();
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'P')", ['p' + id, id, 'w' + id]);
  await db.admin.query("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, 'bob', 'maintainer')", ['w' + id, id]);
  const keys = postgresKeys(postgresStore(db.runtime()));
  const input = {name: 'CI', permissions: ['reports:write'], expiresAt: null};
  const mine = await keys.createService('ann', 'p' + id, input);
  const bobs = await keys.createService('bob', 'p' + id, input);
  assert.deepEqual((await keys.madeBy('admin', id, 'bob')).items.map(item => item.id), [bobs.item.id]);
  assert.deepEqual(await members.remove('admin', id, 'bob', null, {revokeKeys: true}), {decision: 'allow', revoked: 1});
  assert.equal(await keys.find(bobs.key), null);
  assert.ok(await keys.find(mine.key), 'another person\'s key stays');
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_activity WHERE organization_id = $1 AND action = 'key.revoked'", [id])).rows[0].n, 1);
});

test('removing a member without revokeKeys leaves their service keys alive', async () => {
  const id = await company();
  await db.admin.query("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, 'P')", ['p' + id, id, 'w' + id]);
  const keys = postgresKeys(postgresStore(db.runtime()));
  const made = await keys.createService('ann', 'p' + id, {name: 'CI', permissions: ['reports:write'], expiresAt: null});
  assert.deepEqual(await members.remove('admin', id, 'ann'), {decision: 'allow'});
  assert.ok(await keys.find(made.key));
});
