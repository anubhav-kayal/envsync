import {randomUUID} from 'node:crypto';
import {recordOrganizationEvent} from './activity.mjs';
import {authorize} from './authorize.mjs';
import {codeDigest, newCode, normalizeCode} from './operator.mjs';
import {organizationRole, organizationWork} from './organizations.mjs';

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
 * Invitations in PostgreSQL. Managing them is for owners and administrators, and only the owner may invite
 * administrators. Results are `{decision}` (allow, hide, forbid) plus what was asked for, or a `{problem}`.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresInvitations(store) {
  const {inOrganization} = organizationWork(store);
  const event = (org, id, action, detail) => ({action, subject: {kind: 'organization', id: org.id, label: org.name}, detail: {invitation: id, ...detail}});
  const named = async (client, id) => (await client.query('SELECT id, name FROM envsync_organizations WHERE id = $1', [id])).rows[0];

  return {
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
