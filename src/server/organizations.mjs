import {randomUUID} from 'node:crypto';
import {recordOrganizationEvent} from './activity.mjs';
import {eraseProjects} from './erase.mjs';
import {authorize} from './authorize.mjs';
import {personPrincipal} from './principal.mjs';

/** A person may own at most this many organizations, so one account cannot fill the directory. */
export const ownedLimit = 20;

/** The organization address is taken by another organization. */
export class AddressInUse extends Error {}
/** The person already owns as many organizations as allowed. */
export class OwnedLimit extends Error {}

/** An organization role as the one authorize() knows: a plain member can see the organization and nothing more. */
export const organizationRole = role => role === 'member' ? 'viewer' : role;

/** A display name: 1 to 100 characters, no control characters. Null when it is not one. */
export function cleanName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && [...name].length <= 100 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

/** An address as written in a URL or typed by a person: lower-case letters, digits, dot, hyphen, underscore. Null when it is not one. */
export function cleanAddress(value) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9._-]{0,99}$/.test(address) ? address : null;
}

/** The address suggested by a name: "Acme Payments" becomes "acme-payments". Null when nothing usable is left. */
export function addressFromName(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 100);
  return cleanAddress(slug);
}

const shape = row => ({id: row.id, address: row.address, name: row.name, role: row.role, requireSecondFactor: row.requireSecondFactor});
const columns = 'o.id, o.address, o.name, o.require_second_factor AS "requireSecondFactor"';

/**
 * Makes `userId` the owner of each named organization that has no owner, creating one that does not exist yet.
 * An organization that already has an owner is left alone: a setup code cannot take one over. Runs inside the
 * transaction that spends the setup code, so the code and the claims succeed or fail together.
 * @param {import('pg').PoolClient} client one transaction, with the person's own user scope set
 * @param {string} userId
 * @param {string} personName the name to record as the one who claimed
 * @param {string[]} names the organization names the operator put on the code
 * @returns {Promise<{id: string, address: string, created: boolean}[]>} the organizations now owned
 */
export async function claimOrganizations(client, userId, personName, names) {
  const claimed = [];
  const actor = personPrincipal(userId, personName);
  await client.query("SELECT set_config('envsync.claim', 'on', true)");
  for (const name of names) {
    const address = cleanAddress(name) ?? addressFromName(name);
    if (!address) continue;
    const fresh = randomUUID();
    await client.query("SELECT set_config('envsync.organization', $1, true)", [fresh]);
    const {rowCount: created} = await client.query('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $2, $3) ON CONFLICT (address) DO NOTHING', [fresh, address, name]);
    const {rows: [found]} = await client.query('SELECT id FROM envsync_organizations WHERE address = $1', [address]);
    await client.query("SELECT set_config('envsync.organization', $1, true)", [found.id]);
    const {rowCount} = await client.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING", [found.id, userId]);
    if (!rowCount) continue;
    await recordOrganizationEvent(client, found.id, {actor, action: 'organization.claimed', subject: {kind: 'organization', id: found.id, label: name}, detail: {created: created === 1}});
    claimed.push({id: found.id, address, created: created === 1});
  }
  await client.query("SELECT set_config('envsync.claim', '', true)");
  return claimed;
}

/**
 * The two helpers organization work is built from. `inOrganization` runs `work` in one transaction that opens
 * the person's own rows and the organization's, with the person's role in it (null when they are not a member)
 * and the principal to record. `decide` turns a stored role and an action into allow, hide or forbid.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function organizationWork(store) {
  /**
   * @template T
   * @param {string} userId
   * @param {string} id
   * @param {(client: import('pg').PoolClient, who: {role: string | null, actor: import('./principal.mjs').Principal}) => Promise<T>} work
   */
  const inOrganization = (userId, id, work) => store.within({'envsync.user': userId, 'envsync.organization': id}, async client => {
    const {rows: [member]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, userId]);
    const {rows: [person]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
    return work(client, {role: member?.role ?? null, actor: personPrincipal(userId, person?.name)});
  });
  const decide = (role, action) => authorize({kind: 'person', role: role ? organizationRole(role) : null}, action);
  return {inOrganization, decide};
}

/**
 * Organizations in PostgreSQL. Every call names the person acting: they must be a member to see an
 * organization at all, and what else they may do comes from authorize(), read inside the same transaction
 * as the change so a role that has just changed is never acted on from a stale read.
 * Results are `{decision: 'hide' | 'forbid'}` when the person may not, so the route can answer 404 or 403.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresOrganizations(store) {
  const {inOrganization, decide} = organizationWork(store);
  const addressTaken = error => error?.code === '23505' && String(error.constraint).includes('address');

  return {
    /** The organizations the person belongs to, with their role in each. */
    list: userId => store.within({'envsync.user': userId}, async client => {
      const {rows} = await client.query(`SELECT ${columns}, m.role FROM envsync_organizations o
        JOIN envsync_members m ON m.organization_id = o.id WHERE m.user_id = $1 ORDER BY o.name, o.id`, [userId]);
      return rows.map(shape);
    }),

    /** One organization the person belongs to, or null. */
    get: (userId, id) => store.within({'envsync.user': userId, 'envsync.organization': id}, async client => {
      const {rows: [row]} = await client.query(`SELECT ${columns}, m.role FROM envsync_organizations o
        JOIN envsync_members m ON m.organization_id = o.id WHERE o.id = $1 AND m.user_id = $2`, [id, userId]);
      return row ? shape(row) : null;
    }),

    /**
     * Makes an organization with the person as its owner. Throws AddressInUse or OwnedLimit.
     * @param {string} userId
     * @param {{name: string, address: string}} input
     * @param {string | null} [from] the caller's network address, for the record
     */
    async create(userId, {name, address}, from = null) {
      const id = randomUUID();
      try {
        return await inOrganization(userId, id, async (client, {actor}) => {
          const {rows: [owned]} = await client.query("SELECT count(*)::int AS n FROM envsync_members WHERE user_id = $1 AND role = 'owner'", [userId]);
          if (owned.n >= ownedLimit) throw new OwnedLimit();
          await client.query('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $2, $3)', [id, address, name]);
          await client.query("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, 'owner')", [id, userId]);
          await recordOrganizationEvent(client, id, {actor, action: 'organization.created', subject: {kind: 'organization', id, label: name}, detail: {address}, address: from});
          return {id, address, name, role: 'owner', requireSecondFactor: false};
        });
      } catch (error) {
        if (addressTaken(error)) throw new AddressInUse();
        throw error;
      }
    },

    /**
     * Renames an organization (administrators), and changes its address or whether it requires a second factor (owner only).
     * Any may be absent. `{problem: 'owner_factor'}` when the owner has no factor of their own to require one with.
     * @param {string} userId
     * @param {string} id
     * @param {{name?: string, address?: string, requireSecondFactor?: boolean}} changes
     * @param {string | null} [from]
     */
    async update(userId, id, changes, from = null) {
      try {
        return await inOrganization(userId, id, async (client, {role, actor}) => {
          if (!role) return {decision: 'hide'};
          for (const [field, action] of [['name', 'organization.edit'], ['address', 'organization.address']]) {
            if (changes[field] === undefined) continue;
            const decision = decide(role, action);
            if (decision !== 'allow') return {decision};
          }
          if (changes.requireSecondFactor !== undefined) {
            const rule = decide(role, 'organization.second_factor_rule');
            if (rule !== 'allow') return {decision: rule};
          }
          const {rows: [before]} = await client.query('SELECT address, name, require_second_factor AS "requireSecondFactor" FROM envsync_organizations WHERE id = $1 FOR UPDATE', [id]);
          const name = changes.name ?? before.name;
          const address = changes.address ?? before.address;
          const required = changes.requireSecondFactor ?? before.requireSecondFactor;
          // Requiring a factor of everyone starts with the owner having one, so the owner is never the first person it locks out.
          if (required && !before.requireSecondFactor) {
            const {rows: [owner]} = await client.query('SELECT has_factor FROM envsync_users WHERE id = $1', [actor.id]);
            if (!owner?.has_factor) return {problem: 'owner_factor'};
          }
          await client.query('UPDATE envsync_organizations SET name = $2, address = $3, require_second_factor = $4 WHERE id = $1', [id, name, address, required]);
          if (name !== before.name) {
            await recordOrganizationEvent(client, id, {actor, action: 'organization.renamed', subject: {kind: 'organization', id, label: name}, detail: {from: before.name}, address: from});
          }
          if (address !== before.address) {
            await recordOrganizationEvent(client, id, {actor, action: 'organization.address_changed', subject: {kind: 'organization', id, label: name}, detail: {from: before.address, to: address}, address: from});
          }
          if (required !== before.requireSecondFactor) {
            await recordOrganizationEvent(client, id, {actor, action: required ? 'organization.second_factor_required' : 'organization.second_factor_optional', subject: {kind: 'organization', id, label: name}, address: from});
          }
          return {decision: 'allow'};
        });
      } catch (error) {
        if (addressTaken(error)) throw new AddressInUse();
        throw error;
      }
    },

    /**
     * Hands ownership to another member; the owner becomes an administrator. The organization row is locked
     * first and the caller's role read again under the lock, so of several transfers started together one
     * wins and the others find they are no longer the owner.
     * `{problem: 'target'}` when the new owner is not a member, or is the caller.
     * @param {string} userId
     * @param {string} id
     * @param {string} target
     * @param {string | null} [from]
     */
    transfer: (userId, id, target, from = null) => inOrganization(userId, id, async (client, {role, actor}) => {
      if (!role) return {decision: 'hide'};
      const early = decide(role, 'organization.transfer');
      if (early !== 'allow') return {decision: early};
      const {rows: [org]} = await client.query('SELECT name FROM envsync_organizations WHERE id = $1 FOR UPDATE', [id]);
      // Both member rows are locked, in a fixed order, and read again: a member who is being removed or is leaving
      // holds their own row, so this waits for that and then finds them gone instead of promoting nobody.
      const {rows: held} = await client.query('SELECT user_id, role FROM envsync_members WHERE organization_id = $1 AND user_id = ANY($2) ORDER BY user_id FOR UPDATE', [id, [userId, target]]);
      const roles = Object.fromEntries(held.map(row => [row.user_id, row.role]));
      const decision = decide(roles[userId] ?? null, 'organization.transfer');
      if (decision !== 'allow') return {decision};
      if (target === userId || !roles[target]) return {problem: 'target'};
      // The old owner steps down first: at most one owner exists at any moment, and the index enforces it.
      await client.query("UPDATE envsync_members SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [id, userId]);
      const {rowCount} = await client.query("UPDATE envsync_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2", [id, target]);
      if (rowCount !== 1) throw new Error('The new owner could not be promoted; the transfer is rolled back');
      await recordOrganizationEvent(client, id, {actor, action: 'organization.ownership_transferred', subject: {kind: 'organization', id, label: org.name}, detail: {from: userId, to: target}, address: from});
      return {decision: 'allow'};
    }),

    /**
     * Everything recorded in the organization, newest first, one page: its people and invitations, workspaces,
     * projects, and the changes made to them. Administrators and the owner may read it. `next` is the cursor
     * for the following page, or null at the end.
     * @param {string} userId
     * @param {string} id
     * @param {{limit: number, before: string | null, action: string | null, actorKind: string | null, since: string | null, until: string | null}} filter
     */
    activity: (userId, id, {limit, before, action, actorKind, since, until}) => inOrganization(userId, id, async (client, {role}) => {
      if (!role) return {decision: 'hide'};
      const decision = decide(role, 'activity.read_all');
      if (decision !== 'allow') return {decision};
      const {rows} = await client.query(`SELECT id, occurred_at AS "occurredAt",
          actor_kind AS "actorKind", actor_id AS "actorId", actor_label AS "actorLabel", action,
          subject_kind AS "subjectKind", subject_id AS "subjectId", subject_label AS "subjectLabel", detail, address
        FROM envsync_activity
        WHERE organization_id = $1 AND ($2::bigint IS NULL OR id < $2) AND ($3::text IS NULL OR action = $3)
          AND ($4::text IS NULL OR actor_kind = $4) AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::timestamptz IS NULL OR occurred_at <= $6)
        ORDER BY id DESC LIMIT $7`, [id, before, action, actorKind, since, until, limit + 1]);
      const page = rows.slice(0, limit);
      return {decision: 'allow', items: page, next: rows.length > limit ? String(page[page.length - 1].id) : null};
    }),

    /**
     * Deletes an organization with its people, workspaces, projects and their data (owner only). The row is locked
     * and the caller's role read again under the lock, so a transfer that has just happened is respected.
     * The record that it happened is kept, under the organization's id.
     */
    remove: (userId, id, from = null) => inOrganization(userId, id, async (client, {role, actor}) => {
      if (!role) return {decision: 'hide'};
      const early = decide(role, 'organization.delete');
      if (early !== 'allow') return {decision: early};
      const {rows: [org]} = await client.query('SELECT name FROM envsync_organizations WHERE id = $1 FOR UPDATE', [id]);
      const {rows: [now]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, userId]);
      const decision = decide(now?.role ?? null, 'organization.delete');
      if (decision !== 'allow') return {decision};
      const projects = await eraseProjects(client, id, null);
      await client.query("SELECT set_config('envsync.project', '', true)");
      await client.query('DELETE FROM envsync_organizations WHERE id = $1', [id]);
      await recordOrganizationEvent(client, id, {actor, action: 'organization.deleted', subject: {kind: 'organization', id, label: org.name}, detail: {projects}, address: from});
      return {decision: 'allow'};
    }),
  };
}
