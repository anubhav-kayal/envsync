import {randomUUID} from 'node:crypto';
import {recordOrganizationEvent} from './activity.mjs';
import {authorize} from './authorize.mjs';
import {codeDigest, newCode, normalizeCode} from './operator.mjs';
import {organizationRole, organizationWork} from './organizations.mjs';
import {personPrincipal} from './principal.mjs';

/** The most invitations an organization may have open at once, so a stolen session cannot fill the table. */
export const openLimit = 100;
/** The roles an invitation can give, and the workspace roles it can add. */
export const invitedRoles = ['administrator', 'member'];

/** A new invitation code: "join-" and four groups of four characters. Only its digest is ever stored. */
export const newInvitationCode = () => 'join-' + newCode();

/** The digest a typed invitation code is stored under, or null when it cannot be a code. Case, spaces and hyphens do not matter. */
export function invitationDigest(text) {
  const plain = typeof text === 'string' ? normalizeCode(text.trim().replace(/^join-/i, '')) : null;
  return plain ? codeDigest('invitation', plain) : null;
}

const decide = (role, action) => authorize({kind: 'person', role: role ? organizationRole(role) : null}, action);

// An invitation can still be used: not revoked, not expired, not spent. Evaluated again by every statement that counts a use.
const open = 'revoked_at IS NULL AND expires_at > now() AND uses < max_uses';

/**
 * Whether the person who made an invitation may still make it: they must still be a member whose role manages
 * invitations (and the owner, for an administrator invitation). Locks their membership, so removing them
 * cannot slip between this check and the use that follows.
 */
async function creatorStillMayInvite(client, row) {
  const {rows: [maker]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2 FOR SHARE', [row.organizationId, row.createdBy]);
  if (decide(maker?.role ?? null, 'invitation.manage') !== 'allow') return false;
  return row.role !== 'administrator' || decide(maker.role, 'administrator.manage') === 'allow';
}

/**
 * Whether an invitation can be used right now, by the same test as using it: it is open and its maker may still
 * make it. Reads only; nothing is counted. The transaction needs `envsync.credential` set to the digest.
 * @param {import('pg').PoolClient} client
 * @param {string} digest
 */
export async function invitationUsable(client, digest) {
  const {rows: [row]} = await client.query(`SELECT organization_id AS "organizationId", role, created_by AS "createdBy" FROM envsync_invitations WHERE digest = $1 AND ${open}`, [digest]);
  if (!row) return false;
  await client.query("SELECT set_config('envsync.organization', $1, true)", [row.organizationId]);
  return creatorStillMayInvite(client, row);
}

/**
 * Uses one invitation for a person in the transaction the caller already holds, which must have `envsync.user`
 * and `envsync.credential` (the digest) set. Answers `{problem: 'invalid'}` for every way an invitation can fail
 * (unknown, revoked, expired, spent, or its maker lost their authority), so a caller learns nothing more.
 * A person who is already a member keeps their role and uses nothing up: `joined` is false.
 * @param {import('pg').PoolClient} client
 * @param {string} userId
 * @param {string} digest
 * @param {string | null} [from]
 */
export async function acceptInvitation(client, userId, digest, from = null) {
  // The row is locked, so accepts of one invitation run one after another and each sees the last one's use.
  const {rows: [row]} = await client.query(`SELECT id, organization_id AS "organizationId", role, workspace_id AS "workspaceId",
    workspace_role AS "workspaceRole", created_by AS "createdBy" FROM envsync_invitations WHERE digest = $1 AND ${open} FOR UPDATE`, [digest]);
  if (!row) return {problem: 'invalid'};
  await client.query("SELECT set_config('envsync.organization', $1, true)", [row.organizationId]);
  if (!await creatorStillMayInvite(client, row)) return {problem: 'invalid'};
  const {rows: [org]} = await client.query('SELECT id, address, name FROM envsync_organizations WHERE id = $1', [row.organizationId]);
  const {rows: [held]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [row.organizationId, userId]);
  if (held) return {decision: 'allow', joined: false, organization: {...org, role: held.role}};
  await client.query('UPDATE envsync_invitations SET uses = uses + 1 WHERE id = $1', [row.id]);
  await client.query('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [row.organizationId, userId, row.role]);
  if (row.workspaceId) {
    await client.query('INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)',
      [row.workspaceId, row.organizationId, userId, row.workspaceRole]);
  }
  const {rows: [person]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
  await recordOrganizationEvent(client, row.organizationId, {
    actor: personPrincipal(userId, person?.name), action: 'invitation.accepted', subject: {kind: 'organization', id: org.id, label: org.name},
    detail: {invitation: row.id, role: row.role, ...(row.workspaceId ? {workspace: row.workspaceId} : {})}, address: from,
  });
  return {decision: 'allow', joined: true, organization: {...org, role: row.role}};
}

/**
 * Invitations in PostgreSQL. Managing them is for owners and administrators, and only the owner may invite
 * administrators. Results are `{decision}` (allow, hide, forbid) plus what was asked for, or a `{problem}`.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresInvitations(store) {
  const {inOrganization} = organizationWork(store);
  const event = (org, id, action, detail) => ({action, subject: {kind: 'organization', id: org.id, label: org.name}, detail: {invitation: id, ...detail}});
  const named = async (client, id) => (await client.query('SELECT id, name FROM envsync_organizations WHERE id = $1', [id])).rows[0];

  return {
    /**
     * What a code offers, for the person about to use it: the organization's name, the role and the workspace.
     * Null for anything that cannot be used, whatever the reason. Reads only; nothing is counted.
     * @param {string} digest
     */
    preview: digest => store.within({'envsync.credential': digest}, async client => {
      const {rows: [row]} = await client.query(`SELECT organization_id AS "organizationId", role, workspace_id AS "workspaceId",
        workspace_role AS "workspaceRole", created_by AS "createdBy", expires_at AS "expiresAt" FROM envsync_invitations WHERE digest = $1 AND ${open}`, [digest]);
      if (!row) return null;
      await client.query("SELECT set_config('envsync.organization', $1, true)", [row.organizationId]);
      if (!await creatorStillMayInvite(client, row)) return null;
      const {rows: [org]} = await client.query('SELECT name FROM envsync_organizations WHERE id = $1', [row.organizationId]);
      const {rows: [space]} = row.workspaceId ? await client.query('SELECT name FROM envsync_workspaces WHERE id = $1', [row.workspaceId]) : {rows: []};
      return {organization: org.name, role: row.role, workspace: space?.name ?? null, workspaceRole: row.workspaceRole, expiresAt: row.expiresAt};
    }),

    /** Uses an invitation for a signed-in person; see acceptInvitation. */
    accept: (userId, digest, from = null) => store.within({'envsync.user': userId, 'envsync.credential': digest}, client => acceptInvitation(client, userId, digest, from)),

    /** Makes an invitation. The plain code is in the answer once and is not stored. */
    create: (userId, organization, {role, workspaceId = null, workspaceRole = null, maxUses, hours}, from = null) => inOrganization(userId, organization, async (client, {role: mine, actor}) => {
      if (!mine) return {decision: 'hide'};
      const early = decide(mine, role === 'administrator' ? 'administrator.manage' : 'invitation.manage');
      if (early !== 'allow') return {decision: early};
      const manage = decide(mine, 'invitation.manage');
      if (manage !== 'allow') return {decision: manage};
      if (workspaceId) {
        const {rowCount} = await client.query('SELECT 1 FROM envsync_workspaces WHERE id = $1 AND organization_id = $2', [workspaceId, organization]);
        if (!rowCount) return {problem: 'workspace'};
      }
      // One at a time per organization, so the limit holds however many are made together.
      const org = (await client.query('SELECT id, name FROM envsync_organizations WHERE id = $1 FOR UPDATE', [organization])).rows[0];
      const {rows: [count]} = await client.query(`SELECT count(*)::int AS n FROM envsync_invitations WHERE organization_id = $1 AND ${open}`, [organization]);
      if (count.n >= openLimit) return {problem: 'limit'};
      const code = newInvitationCode();
      const id = randomUUID();
      const {rows: [made]} = await client.query(`INSERT INTO envsync_invitations(id, digest, organization_id, role, workspace_id, workspace_role, max_uses, expires_at, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8), $9) RETURNING expires_at AS "expiresAt"`,
      [id, invitationDigest(code), organization, role, workspaceId, workspaceRole, maxUses, hours, userId]);
      await recordOrganizationEvent(client, organization, {actor, ...event(org, id, 'invitation.created', {role, maxUses, ...(workspaceId ? {workspace: workspaceId} : {})}), address: from});
      return {decision: 'allow', item: {id, code, role, workspaceId, workspaceRole, uses: 0, maxUses, expiresAt: made.expiresAt}};
    }),

    /** The 200 latest invitations of an organization, newest first, with who made each and whether it can still be used. */
    list: (userId, organization) => inOrganization(userId, organization, async (client, {role}) => {
      if (!role) return {decision: 'hide'};
      const decision = decide(role, 'invitation.manage');
      if (decision !== 'allow') return {decision};
      const {rows} = await client.query(`SELECT i.id, i.role, i.workspace_id AS "workspaceId", i.workspace_role AS "workspaceRole", i.uses, i.max_uses AS "maxUses",
        i.expires_at AS "expiresAt", i.revoked_at AS "revokedAt", i.created_at AS "createdAt", i.created_by AS "createdBy", u.name AS "createdByName",
        CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at <= now() THEN 'expired' WHEN i.uses >= i.max_uses THEN 'used' ELSE 'open' END AS status
        FROM envsync_invitations i LEFT JOIN envsync_users u ON u.id = i.created_by WHERE i.organization_id = $1 ORDER BY i.created_at DESC, i.id LIMIT 200`, [organization]);
      return {decision: 'allow', items: rows};
    }),

    /** Stops an invitation from being used. Revoking one that is already revoked changes nothing. `{problem: 'target'}` when the organization has no such invitation. */
    revoke: (userId, organization, id, from = null) => inOrganization(userId, organization, async (client, {role, actor}) => {
      if (!role) return {decision: 'hide'};
      const decision = decide(role, 'invitation.manage');
      if (decision !== 'allow') return {decision};
      const {rows: [row]} = await client.query('SELECT revoked_at AS "revokedAt" FROM envsync_invitations WHERE id = $1 AND organization_id = $2 FOR UPDATE', [id, organization]);
      if (!row) return {problem: 'target'};
      if (!row.revokedAt) {
        await client.query('UPDATE envsync_invitations SET revoked_at = now() WHERE id = $1', [id]);
        await recordOrganizationEvent(client, organization, {actor, ...event(await named(client, organization), id, 'invitation.revoked', {}), address: from});
      }
      return {decision: 'allow'};
    }),
  };
}
