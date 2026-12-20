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

/** Writes an invitation as the operator would find it, and returns its code. */
async function invitation(id, user, extra = {}) {
  const made = await invites.create(user, id, {...plain, ...extra});
  return {code: made.item.code, digest: invitationDigest(made.item.code), id: made.item.id};
}
const members = id => sql('SELECT user_id, role FROM envsync_members WHERE organization_id = $1 ORDER BY user_id', [id]);

test('accepting makes the person a member with the invited role, adds the workspace place and records it', async () => {
  const id = await company();
  const single = await invitation(id, 'admin');
  const seen = await invites.preview(single.digest);
  assert.deepEqual({...seen, expiresAt: undefined}, {organization: id, role: 'member', workspace: null, workspaceRole: null, expiresAt: undefined});
  const joined = await invites.accept('stranger', single.digest, '203.0.113.9');
  assert.deepEqual(joined, {decision: 'allow', joined: true, organization: {id, address: id, name: id, role: 'member'}});
  assert.deepEqual((await members(id)).find(row => row.user_id === 'stranger'), {user_id: 'stranger', role: 'member'});
  const [event] = await sql("SELECT actor_label, detail, address FROM envsync_activity WHERE organization_id = $1 AND action = 'invitation.accepted'", [id]);
  assert.deepEqual([event.actor_label, event.detail.invitation, event.address], ['STRANGER', single.id, '203.0.113.9']);
  assert.deepEqual(await invites.accept('stranger', single.digest), {problem: 'invalid'}, 'a single-use invitation is spent');

  const spaced = await invitation(id, 'owner', {workspaceId: 'w' + id, workspaceRole: 'consumer', maxUses: 2});
  assert.equal((await invites.preview(spaced.digest)).workspace, 'payments');
  await sql("INSERT INTO envsync_users(id, name) VALUES ('newbie', 'NEWBIE') ON CONFLICT DO NOTHING");
  assert.equal((await invites.accept('newbie', spaced.digest)).joined, true);
  assert.deepEqual(await sql("SELECT role FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = 'newbie'", ['w' + id]), [{role: 'consumer'}]);
});

test('an administrator invitation makes an administrator, and an existing member keeps their role and uses nothing up', async () => {
  const id = await company();
  const boss = await invitation(id, 'owner', {role: 'administrator', maxUses: 1});
  assert.equal((await invites.accept('ann', boss.digest)).organization.role, 'member', 'ann was a member already and is not promoted');
  assert.equal((await sql('SELECT uses FROM envsync_invitations WHERE id = $1', [boss.id]))[0].uses, 0);
  await sql("INSERT INTO envsync_users(id, name) VALUES ('second', 'SECOND') ON CONFLICT DO NOTHING");
  assert.equal((await invites.accept('second', boss.digest)).organization.role, 'administrator');
});

test('unknown, revoked, expired and spent invitations all answer the same, and preview says nothing about them', async () => {
  const id = await company();
  const revoked = await invitation(id, 'owner');
  await invites.revoke('owner', id, revoked.id);
  const expired = await invitation(id, 'owner');
  await sql("UPDATE envsync_invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
  const spent = await invitation(id, 'owner');
  await sql('UPDATE envsync_invitations SET uses = 1 WHERE id = $1', [spent.id]);
  for (const digest of [revoked.digest, expired.digest, spent.digest, invitationDigest('join-AAAA-BBBB-CCCC-DDDD')]) {
    assert.deepEqual(await invites.accept('stranger', digest), {problem: 'invalid'});
    assert.equal(await invites.preview(digest), null);
  }
  assert.equal((await members(id)).some(row => row.user_id === 'stranger'), false);
});

test('parallel accepts never exceed the use limit', async () => {
  const id = await company();
  const many = await invitation(id, 'owner', {maxUses: 3});
  const names = Array.from({length: 8}, (_, index) => 'racer' + index);
  for (const name of names) await sql('INSERT INTO envsync_users(id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [name]);
  const results = await Promise.all(names.map(name => invites.accept(name, many.digest)));
  assert.equal(results.filter(result => result.joined).length, 3);
  assert.equal(results.filter(result => result.problem === 'invalid').length, 5);
  assert.equal((await sql('SELECT uses FROM envsync_invitations WHERE id = $1', [many.id]))[0].uses, 3);
  assert.equal((await members(id)).filter(row => row.user_id.startsWith('racer')).length, 3);
});

test('the same person accepting twice at once joins once and uses one', async () => {
  const id = await company();
  const code = await invitation(id, 'owner', {maxUses: 5});
  await sql("INSERT INTO envsync_users(id, name) VALUES ('twice', 'TWICE') ON CONFLICT DO NOTHING");
  const results = await Promise.all([1, 2, 3].map(() => invites.accept('twice', code.digest)));
  assert.deepEqual(results.map(result => result.joined).sort(), [false, false, true]);
  assert.equal((await sql('SELECT uses FROM envsync_invitations WHERE id = $1', [code.id]))[0].uses, 1);
});

test('an invitation stops when its creator loses authority, leaves or is replaced as owner', async () => {
  const id = await company();
  const byAdmin = await invitation(id, 'admin');
  await sql("UPDATE envsync_members SET role = 'member' WHERE organization_id = $1 AND user_id = 'admin'", [id]);
  assert.deepEqual(await invites.accept('stranger', byAdmin.digest), {problem: 'invalid'});
  assert.equal(await invites.preview(byAdmin.digest), null);
  await sql("UPDATE envsync_members SET role = 'administrator' WHERE organization_id = $1 AND user_id = 'admin'", [id]);
  assert.equal((await invites.accept('stranger', byAdmin.digest)).joined, true, 'it works again while the authority is back');

  const second = await company();
  const byOwner = await invitation(second, 'owner', {role: 'administrator'});
  await sql("UPDATE envsync_members SET role = 'administrator' WHERE organization_id = $1 AND user_id = 'owner'", [second]);
  assert.deepEqual(await invites.accept('newbie', byOwner.digest), {problem: 'invalid'}, 'an administrator invitation needs its maker to still own');

  const third = await company();
  const byLeaver = await invitation(third, 'admin');
  await sql("DELETE FROM envsync_members WHERE organization_id = $1 AND user_id = 'admin'", [third]);
  assert.deepEqual(await invites.accept('newbie', byLeaver.digest), {problem: 'invalid'});
});
