import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {invitationDigest, openLimit, postgresInvitations} from '../src/server/invitations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let invites;
let n = 0;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  invites = postgresInvitations(postgresStore(db.runtime()));
  for (const name of ['owner', 'admin', 'ann', 'stranger']) {
    await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [name, name.toUpperCase(), name + '@example.test']);
  }
});
after(() => db.drop());

const sql = (text, args = []) => db.admin.query(text, args).then(result => result.rows);
/** A fresh organization with an owner, an administrator and an ordinary member, and one workspace. */
async function company() {
  const id = 'org' + ++n;
  await sql('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $1, $1)', [id]);
  for (const [user, role] of [['owner', 'owner'], ['admin', 'administrator'], ['ann', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  }
  await sql('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $3)', ['w' + id, id, 'payments']);
  return id;
}
const plain = {role: 'member', maxUses: 1, hours: 24};

test('owners and administrators make invitations, the code comes back once and only its digest is stored', async () => {
  const id = await company();
  for (const user of ['owner', 'admin']) {
    const made = await invites.create(user, id, plain);
    assert.match(made.item.code, /^join-[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const [row] = await sql('SELECT digest FROM envsync_invitations WHERE id = $1', [made.item.id]);
    assert.equal(row.digest, invitationDigest(made.item.code));
    assert.equal(invitationDigest('JOIN-' + made.item.code.slice(5).toLowerCase().replaceAll('-', ' ')), row.digest, 'case, spaces and hyphens do not matter');
    assert.equal((await sql('SELECT count(*)::int AS n FROM envsync_invitations WHERE digest LIKE $1', ['%' + made.item.code.slice(5, 9) + '%']))[0].n, 0);
  }
  assert.deepEqual(await invites.create('ann', id, plain), {decision: 'forbid'});
  assert.deepEqual(await invites.create('stranger', id, plain), {decision: 'hide'});
});

test('only the owner may invite administrators, and a workspace must belong to the organization', async () => {
  const id = await company();
  assert.deepEqual(await invites.create('admin', id, {...plain, role: 'administrator'}), {decision: 'forbid'});
  assert.equal((await invites.create('owner', id, {...plain, role: 'administrator'})).item.role, 'administrator');
  const other = await company();
  assert.deepEqual(await invites.create('admin', id, {...plain, workspaceId: 'w' + other, workspaceRole: 'viewer'}), {problem: 'workspace'});
  assert.equal((await invites.create('admin', id, {...plain, workspaceId: 'w' + id, workspaceRole: 'consumer'})).item.workspaceRole, 'consumer');
  await assert.rejects(sql("INSERT INTO envsync_invitations(id, digest, organization_id, role, workspace_id, workspace_role, max_uses, expires_at, created_by) VALUES ('x', 'x', $1, 'administrator', $2, 'viewer', 1, now(), 'owner')", [id, 'w' + id]), 'an administrator cannot also get a workspace place');
});

test('listing shows who made each invitation and its state, never a code', async () => {
  const id = await company();
  const open = (await invites.create('admin', id, plain)).item;
  const gone = (await invites.create('owner', id, plain)).item;
  await invites.revoke('owner', id, gone.id);
  await sql("UPDATE envsync_invitations SET uses = 1 WHERE id = $1", [open.id]);
  const {items} = await invites.list('owner', id);
  assert.deepEqual(items.map(item => [item.id, item.status, item.createdByName]).sort(), [[open.id, 'used', 'ADMIN'], [gone.id, 'revoked', 'OWNER']].sort());
  assert.equal(JSON.stringify(items).includes('join-'), false);
  assert.deepEqual(await invites.list('ann', id), {decision: 'forbid'});
  assert.deepEqual(await invites.list('stranger', id), {decision: 'hide'});
});

test('revoking is recorded once, repeats change nothing, and another organization cannot revoke it', async () => {
  const id = await company();
  const other = await company();
  const made = (await invites.create('admin', id, plain)).item;
  assert.deepEqual(await invites.revoke('owner', other, made.id), {problem: 'target'});
  assert.deepEqual(await invites.revoke('ann', id, made.id), {decision: 'forbid'});
  assert.deepEqual(await invites.revoke('admin', id, made.id, '203.0.113.5'), {decision: 'allow'});
  assert.deepEqual(await invites.revoke('admin', id, made.id), {decision: 'allow'});
  const events = await sql("SELECT action, detail, address FROM envsync_activity WHERE organization_id = $1 AND action LIKE 'invitation.%' ORDER BY id", [id]);
  assert.deepEqual(events.map(event => event.action), ['invitation.created', 'invitation.revoked']);
  assert.equal(events[1].address, '203.0.113.5');
  assert.equal(JSON.stringify(events).includes('join-'), false, 'the activity log never holds a code');
});

test('an organization has a limit on open invitations, made together or one by one', async () => {
  const id = await company();
  await sql(`INSERT INTO envsync_invitations(id, digest, organization_id, role, max_uses, expires_at, created_by)
    SELECT 'bulk' || g, 'bulk' || g, $1, 'member', 1, now() + interval '1 day', 'owner' FROM generate_series(1, $2) g`, [id, openLimit - 2]);
  const results = await Promise.all([1, 2, 3, 4].map(() => invites.create('owner', id, plain)));
  assert.equal(results.filter(result => result.decision === 'allow').length, 2);
  assert.equal(results.filter(result => result.problem === 'limit').length, 2);
});
