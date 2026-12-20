import {randomUUID} from 'node:crypto';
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

/**
 * Access keys in PostgreSQL. Results are `{decision}` (allow, hide, forbid) or `{problem: 'limit'}`, plus the item.
 * A key is returned once, in the answer to the call that makes it; after that only its hint is ever shown.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresKeys(store) {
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
      return {decision: 'allow', item, key};
    }),

    /** Revokes one of the person's own keys. Revoking one that is revoked already is not an error. */
    revokePersonal: (userId, id) => store.within({'envsync.user': userId}, async client => {
      const {rowCount} = await client.query("SELECT 1 FROM envsync_tokens WHERE id = $1 AND kind = 'personal' AND user_id = $2 FOR UPDATE", [id, userId]);
      if (!rowCount) return {decision: 'hide'};
      await client.query('UPDATE envsync_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id]);
      return {decision: 'allow'};
    }),
  };
}
