import {revokeKeysMadeBy} from './access-keys.mjs';
import {recordAccountEvent, recordOrganizationEvent} from './activity.mjs';
import {wipeFactors} from './factor-reset.mjs';
import {personPrincipal} from './principal.mjs';
import {organizationWork} from './organizations.mjs';

/** The roles an organization member can be given directly. The owner is changed only by a transfer. */
export const memberRoles = ['administrator', 'member'];

/**
 * The people of an organization. Changes lock the caller's and the target's membership rows and read their
 * roles again under the lock, so a role that changed a moment ago is what is decided on, never a stale read.
 * Results are `{decision}` (allow, hide, forbid) or `{problem: 'target' | 'owner' | 'self'}`.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresMembers(store) {
  const {inOrganization, decide} = organizationWork(store);
  /** Locks the rows in a fixed order, so two changes touching the same people cannot deadlock. */
  const lock = async (client, id, users) => {
    const {rows} = await client.query('SELECT user_id, role FROM envsync_members WHERE organization_id = $1 AND user_id = ANY($2) ORDER BY user_id FOR UPDATE', [id, users]);
    return Object.fromEntries(rows.map(row => [row.user_id, row.role]));
  };
  const subject = (id, org) => ({kind: 'organization', id, label: org});
  const orgName = async (client, id) => (await client.query('SELECT name FROM envsync_organizations WHERE id = $1', [id])).rows[0].name;

  return {
    /** Everyone in the organization, owner first. Administrators and the owner may look. */
    list: (userId, id) => inOrganization(userId, id, async (client, {role}) => {
      if (!role) return {decision: 'hide'};
      const decision = decide(role, 'people.manage');
      if (decision !== 'allow') return {decision};
      const {rows} = await client.query(`SELECT m.user_id AS "userId", u.name, coalesce(u.email, u.sign_in_email) AS email, m.role, m.created_at AS "joinedAt", u.has_factor AS "hasFactor"
        FROM envsync_members m JOIN envsync_users u ON u.id = m.user_id WHERE m.organization_id = $1
        ORDER BY (m.role = 'owner') DESC, (m.role = 'administrator') DESC, u.name, m.user_id`, [id]);
      return {decision: 'allow', items: rows};
    }),

    /**
     * Makes a member an administrator or an ordinary member. Administrators are managed by the owner only.
     * @param {string} userId
     * @param {string} id
     * @param {string} target
     * @param {string} role one of memberRoles
     * @param {string | null} [from]
     */
    setRole: (userId, id, target, role, from = null) => inOrganization(userId, id, async (client, {role: mine, actor}) => {
      if (!mine) return {decision: 'hide'};
      const early = decide(mine, 'people.manage');
      if (early !== 'allow') return {decision: early};
      const held = await lock(client, id, [userId, target]);
      const decision = decide(held[userId] ?? null, 'people.manage');
      if (decision !== 'allow') return {decision};
      if (!held[target]) return {problem: 'target'};
      if (held[target] === 'owner' || target === userId) return {problem: held[target] === 'owner' ? 'owner' : 'self'};
      if (held[target] === role) return {decision: 'allow'};
      const admin = decide(held[userId], 'administrator.manage');
      if (admin !== 'allow' && (role === 'administrator' || held[target] === 'administrator')) return {decision: admin};
      await client.query('UPDATE envsync_members SET role = $3 WHERE organization_id = $1 AND user_id = $2', [id, target, role]);
      await recordOrganizationEvent(client, id, {actor, action: 'member.role_changed', subject: subject(id, await orgName(client, id)), detail: {user: target, from: held[target], to: role}, address: from});
      return {decision: 'allow'};
    }),

    /**
     * Takes a member out of the organization, and with them their workspace places. The owner cannot be removed.
     * With `revokeKeys` the service keys the member made in this organization are revoked in the same transaction.
     */
    remove: (userId, id, target, from = null, {revokeKeys = false} = {}) => inOrganization(userId, id, async (client, {role: mine, actor}) => {
      if (!mine) return {decision: 'hide'};
      const early = decide(mine, 'people.manage');
      if (early !== 'allow') return {decision: early};
      const held = await lock(client, id, [userId, target]);
      const decision = decide(held[userId] ?? null, 'people.manage');
      if (decision !== 'allow') return {decision};
      if (!held[target]) return {problem: 'target'};
      if (target === userId) return {problem: 'self'};
      if (held[target] === 'owner') return {problem: 'owner'};
      const admin = decide(held[userId], 'administrator.manage');
      if (admin !== 'allow' && held[target] === 'administrator') return {decision: admin};
      await client.query('DELETE FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, target]);
      await recordOrganizationEvent(client, id, {actor, action: 'member.removed', subject: subject(id, await orgName(client, id)), detail: {user: target, role: held[target]}, address: from});
      if (revokeKeys) return {decision: 'allow', revoked: await revokeKeysMadeBy(client, id, target, actor, from)};
      return {decision: 'allow'};
    }),

    /**
     * The owner resets a member's second factors, for someone who has lost them. Only for a person who belongs to no other
     * organization, because the reset would reach into the others too: those need the operator. Results are `{decision}` or
     * `{problem: 'target' | 'self' | 'elsewhere' | 'none'}` ('none' when the person has no factor to reset). It is written in
     * the organization's activity and in the person's own security record, and it ends their sessions.
     */
    resetFactors: (userId, id, target, from = null) => store.within({'envsync.user': userId, 'envsync.organization': id, 'envsync.reset': target}, async client => {
      const {rows: [mine]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, userId]);
      if (!mine) return {decision: 'hide'};
      const decision = decide(mine.role, 'factor.reset');
      if (decision !== 'allow') return {decision};
      const held = await lock(client, id, [userId, target]);
      if (!held[target]) return {problem: 'target'};
      if (target === userId) return {problem: 'self'};
      const {rows: [elsewhere]} = await client.query('SELECT count(*)::int AS n FROM envsync_members WHERE user_id = $1 AND organization_id <> $2', [target, id]);
      if (elsewhere.n) return {problem: 'elsewhere'};
      const {rows: [person]} = await client.query('SELECT has_factor, name FROM envsync_users WHERE id = $1', [target]);
      if (!person?.has_factor) return {problem: 'none'};
      const {rows: [by]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
      const actor = personPrincipal(userId, by?.name);
      const org = await orgName(client, id);
      await wipeFactors(client, target);
      await recordOrganizationEvent(client, id, {actor, action: 'member.factors_reset', subject: subject(id, org), detail: {user: target}, address: from});
      await recordAccountEvent(client, target, {actor, action: 'factors.reset', subject: {kind: 'account', id: target, label: person.name}, detail: {organization: org}, address: from});
      return {decision: 'allow'};
    }),

    /** The person leaves. The owner cannot: ownership must be transferred first, so an organization is never ownerless. */
    leave: (userId, id, from = null) => inOrganization(userId, id, async (client, {role, actor}) => {
      if (!role) return {decision: 'hide'};
      const held = await lock(client, id, [userId]);
      if (!held[userId]) return {decision: 'hide'};
      if (held[userId] === 'owner') return {problem: 'owner'};
      await client.query('DELETE FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, userId]);
      await recordOrganizationEvent(client, id, {actor, action: 'member.left', subject: subject(id, await orgName(client, id)), detail: {user: userId, role: held[userId]}, address: from});
      return {decision: 'allow'};
    }),
  };
}
