import {randomUUID} from 'node:crypto';
import {recordAccountEvent, recordOrganizationEvent} from './activity.mjs';
import {personPrincipal} from './principal.mjs';
import {organizationWork} from './organizations.mjs';
import {projectWork} from './projects.mjs';
import {keyDigest, keyHint, keyLimit, newKey} from './tokens.mjs';

// A key is live when it is not revoked and has not expired. Every statement that counts or accepts one uses this.
const live = 'revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())';
const columns = `id, hint, name, kind, project_id AS project, permissions, expires_at AS "expiresAt", last_used_at AS "lastUsedAt",
  created_at AS "createdAt", created_by AS "createdBy",
  CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at IS NOT NULL AND expires_at <= now() THEN 'expired' ELSE 'active' END AS state`;
// A list shows the newest hundred, so one person's history cannot make a page without end.
const listing = 'ORDER BY created_at DESC, id LIMIT 100';
/** A key is noted as used at most once a minute, so a busy pipeline does not rewrite its row on every request. */
const noteUse = "UPDATE envsync_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')";

/** The person as the record names them. */
const actorOf = async (client, userId) => personPrincipal(userId, (await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId])).rows[0]?.name);

/**
 * Access keys in PostgreSQL. Results are `{decision}` (allow, hide, forbid) or `{problem: 'limit'}`, plus the item.
 * A key is returned once, in the answer to the call that makes it; after that only its hint is ever shown.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresKeys(store) {
  const {inProject} = projectWork(store);
  const {inOrganization, decide} = organizationWork(store);

  return {
    /**
     * Finds the live key that a presented key is, and notes that it was used. Null for anything else: unknown,
     * revoked, expired, or text that cannot be a key. Read again on every request, so a revoked key stops at once.
     * @param {string} presented
     */
    async find(presented) {
      const digest = keyDigest(presented);
      if (!digest) return null;
      return store.within({'envsync.credential': digest}, async client => {
        const {rows: [found]} = await client.query(`SELECT id, name, kind, user_id AS "userId", project_id AS project, permissions
          FROM envsync_tokens WHERE digest = $1 AND ${live}`, [digest]);
        if (!found) return null;
        await client.query(noteUse, [found.id]);
        return found;
      });
    },

    /** The person's own keys, newest first, revoked and expired ones included. */
    listPersonal: userId => store.within({'envsync.user': userId}, async client => {
      const {rows} = await client.query(`SELECT ${columns} FROM envsync_tokens WHERE kind = 'personal' AND user_id = $1 ${listing}`, [userId]);
      return rows;
    }),

    /**
     * Makes a personal key. The person's row is locked while live keys are counted, so parallel requests cannot pass the limit.
     * @param {string} userId
     * @param {{name: string, permissions: string[], expiresAt: string | null}} input
     */
    createPersonal: (userId, input) => store.within({'envsync.user': userId}, async client => {
      await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
      const {rows: [{count}]} = await client.query(`SELECT count(*)::int AS count FROM envsync_tokens WHERE kind = 'personal' AND user_id = $1 AND ${live}`, [userId]);
      if (count >= keyLimit) return {problem: 'limit'};
      const key = newKey();
      const {rows: [item]} = await client.query(`INSERT INTO envsync_tokens(id, digest, hint, name, kind, user_id, created_by, permissions, expires_at)
        VALUES ($1, $2, $3, $4, 'personal', $5, $5, $6, $7) RETURNING ${columns}`,
      [randomUUID(), keyDigest(key), keyHint(key), input.name, userId, input.permissions, input.expiresAt]);
      // A personal key belongs to no organization, so it is written in the person's own security record. Never the key itself.
      await recordAccountEvent(client, userId, {actor: await actorOf(client, userId), action: 'key.created', subject: {kind: 'key', id: item.id, label: input.name},
        detail: {kind: 'personal', permissions: input.permissions, expiresAt: input.expiresAt}});
      return {decision: 'allow', item, key};
    }),

    /** Revokes one of the person's own keys. Revoking one that is revoked already is not an error, and is not recorded twice. */
    revokePersonal: (userId, id) => store.within({'envsync.user': userId}, async client => {
      const {rowCount} = await client.query("SELECT 1 FROM envsync_tokens WHERE id = $1 AND kind = 'personal' AND user_id = $2 FOR UPDATE", [id, userId]);
      if (!rowCount) return {decision: 'hide'};
      const {rows: [revoked]} = await client.query('UPDATE envsync_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name', [id]);
      if (revoked) {
        await recordAccountEvent(client, userId, {actor: await actorOf(client, userId), action: 'key.revoked', subject: {kind: 'key', id, label: revoked.name}, detail: {kind: 'personal'}});
      }
      return {decision: 'allow'};
    }),

    /** The service keys of a project, for those who may manage them (maintainers and above). */
    listService: (userId, project) => inProject(userId, project, 'service_key.manage', async client => {
      const {rows} = await client.query(`SELECT ${columns} FROM envsync_tokens WHERE kind = 'service' AND project_id = $1 ${listing}`, [project]);
      return {decision: 'allow', items: rows};
    }),

    /** Makes a service key for a project. The project row is locked while live keys are counted. */
    createService: (userId, project, input, from = null) => inProject(userId, project, 'service_key.manage', async (client, {project: found, actor}) => {
      // A service key is not a person, so the rule cannot stop it later; it is stopped here, at the person who makes it.
      const {rows: [rule]} = await client.query('SELECT o.require_second_factor AS required, u.has_factor AS "hasFactor" FROM envsync_organizations o, envsync_users u WHERE o.id = $1 AND u.id = $2', [found.organizationId, userId]);
      if (rule?.required && !rule.hasFactor) return {problem: 'factor'};
      const {rows: [{count}]} = await client.query(`SELECT count(*)::int AS count FROM envsync_tokens WHERE kind = 'service' AND project_id = $1 AND ${live}`, [project]);
      if (count >= keyLimit) return {problem: 'limit'};
      const key = newKey();
      const {rows: [item]} = await client.query(`INSERT INTO envsync_tokens(id, digest, hint, name, kind, organization_id, project_id, created_by, permissions, expires_at)
        VALUES ($1, $2, $3, $4, 'service', $5, $6, $7, $8, $9) RETURNING ${columns}`,
      [randomUUID(), keyDigest(key), keyHint(key), input.name, found.organizationId, project, userId, input.permissions, input.expiresAt]);
      await recordOrganizationEvent(client, found.organizationId, {actor, action: 'key.created', subject: {kind: 'project', id: project, label: found.name},
        detail: {key: item.id, name: input.name, kind: 'service', permissions: input.permissions, expiresAt: input.expiresAt}, address: from});
      return {decision: 'allow', item, key};
    }),

    /** Revokes a service key of a project. */
    revokeService: (userId, project, id, from = null) => inProject(userId, project, 'service_key.manage', async (client, {project: found, actor}) => {
      const {rows: [key]} = await client.query("SELECT name, revoked_at AS \"revokedAt\" FROM envsync_tokens WHERE id = $1 AND kind = 'service' AND project_id = $2 FOR UPDATE", [id, project]);
      if (!key) return {decision: 'hide'};
      if (key.revokedAt) return {decision: 'allow'};
      await client.query('UPDATE envsync_tokens SET revoked_at = now() WHERE id = $1', [id]);
      await recordOrganizationEvent(client, found.organizationId, {actor, action: 'key.revoked', subject: {kind: 'project', id: project, label: found.name}, detail: {key: id, name: key.name, kind: 'service'}, address: from});
      return {decision: 'allow'};
    }),

    /**
     * The live service keys a person made in an organization, for the prompt that appears before they are removed.
     * Those who manage people may ask.
     */
    madeBy: (userId, organization, target) => inOrganization(userId, organization, async (client, {role}) => {
      if (!role) return {decision: 'hide'};
      const decision = decide(role, 'people.manage');
      if (decision !== 'allow') return {decision};
      const {rows} = await client.query(`SELECT ${columns} FROM envsync_tokens WHERE kind = 'service' AND organization_id = $1 AND created_by = $2 AND ${live} ${listing}`, [organization, target]);
      return {decision: 'allow', items: rows};
    }),
  };
}

/**
 * Revokes every live service key a person made in an organization, inside the caller's transaction, and records
 * each. Used when that person is removed and the one who removes them chose to take their keys with them.
 * @param {import('pg').PoolClient} client one transaction with the organization scope set
 * @param {string} organization
 * @param {string} target the person whose keys go
 * @param {import('./principal.mjs').Principal} actor
 * @param {string | null} [from]
 * @returns {Promise<number>} how many keys were revoked
 */
export async function revokeKeysMadeBy(client, organization, target, actor, from = null) {
  const {rows} = await client.query(`WITH gone AS (
      UPDATE envsync_tokens SET revoked_at = now() WHERE kind = 'service' AND organization_id = $1 AND created_by = $2 AND ${live}
      RETURNING id, name, project_id AS project
    ) SELECT gone.id, gone.name, gone.project, coalesce(p.name, gone.project) AS label
    FROM gone LEFT JOIN envsync_projects p ON p.id = gone.project`, [organization, target]);
  for (const key of rows) {
    await recordOrganizationEvent(client, organization, {actor, action: 'key.revoked', subject: {kind: 'project', id: key.project, label: key.label},
      detail: {key: key.id, name: key.name, kind: 'service', reason: 'maker removed'}, address: from});
  }
  return rows.length;
}
