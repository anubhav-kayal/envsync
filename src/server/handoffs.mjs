import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {recordAccountEvent} from './activity.mjs';
import {personPrincipal} from './principal.mjs';
import {lifetimes, maxPayloadLength} from '../envelope.mjs';

/** A person has at most this many live handoffs; a withdrawn, spent or expired one no longer counts. */
export const handoffLimit = 20;
const live = "payload IS NOT NULL AND withdrawn_at IS NULL AND expires_at > now() AND NOT (single_open AND opened_at IS NOT NULL)";
const stateOf = `CASE WHEN withdrawn_at IS NOT NULL THEN 'withdrawn' WHEN single_open AND opened_at IS NOT NULL THEN 'opened'
  WHEN expires_at <= now() THEN 'expired' ELSE 'ready' END`;

/** The token of a link: 128 random bits, never stored; only this digest is. */
export const newToken = () => 'hand-' + randomBytes(16).toString('base64url');
export const tokenShape = /^hand-[A-Za-z0-9_-]{22}$/;
export const tokenDigest = token => createHash('sha256').update(token).digest('hex');

/**
 * Reads the body of a create request. `lifetime` is seconds, `singleOpen` an optional boolean, `payload` the sealed text.
 * @param {any} body
 * @returns {{payload: string, lifetime: number, singleOpen: boolean} | {wrong: string, title: string}}
 */
export function readHandoffInput(body) {
  const {payload, lifetime, singleOpen = false} = body ?? {};
  if (typeof payload !== 'string' || !/^[A-Za-z0-9_-]{37,}$/.test(payload) || payload.length > maxPayloadLength) return {wrong: 'payload', title: 'Send the sealed text, at most 32 KiB before sealing'};
  if (!Number.isInteger(lifetime) || lifetime < lifetimes.min || lifetime > lifetimes.max) return {wrong: 'lifetime', title: 'A handoff lasts from 5 minutes to 24 hours'};
  if (typeof singleOpen !== 'boolean') return {wrong: 'single_open', title: 'Single open is true or false'};
  return {payload, lifetime, singleOpen};
}

/**
 * Handoffs in PostgreSQL. A handoff is sealed by its sender, so nothing here can read it. States read differently:
 * `ready`, `opened` (a single-open one that was), `expired`, `withdrawn`, and `unknown` for a token that matches nothing.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresHandoffs(store) {
  const actorOf = async (client, userId) => personPrincipal(userId, (await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId])).rows[0]?.name);
  return {
    /**
     * Makes a handoff for a person, or for nobody when `userId` is null (only where the operator allowed that).
     * @param {string | null} userId
     * @param {{payload: string, lifetime: number, singleOpen: boolean}} input
     * @param {{id: string, name: string} | null} [key] the access key that made it, if one did; the activity names it beside the person
     */
    async create(userId, {payload, lifetime, singleOpen}, key = null) {
      const token = newToken();
      const digest = tokenDigest(token);
      return store.within(userId ? {'envsync.user': userId} : {'envsync.credential': digest}, async client => {
        if (userId) {
          await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
          const {rows: [{count}]} = await client.query(`SELECT count(*)::int AS count FROM envsync_handoffs WHERE created_by = $1 AND ${live}`, [userId]);
          if (count >= handoffLimit) return {problem: 'limit'};
        }
        const id = randomUUID();
        const {rows: [{expiresAt}]} = await client.query(`INSERT INTO envsync_handoffs(digest, id, created_by, payload, expires_at, single_open)
          VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), $6) RETURNING expires_at AS "expiresAt"`, [digest, id, userId, payload, lifetime, singleOpen]);
        if (userId) {
          await recordAccountEvent(client, userId, {actor: await actorOf(client, userId), action: 'handoff.created', subject: {kind: 'handoff', id},
            detail: {expiresAt, singleOpen, ...(key ? {key: {id: key.id, name: key.name}} : {})}});
        }
        return {item: {id, token, expiresAt, singleOpen}};
      });
    },

    /** What a token stands for, without using it up. An expired payload is erased on the way. */
    status: token => store.within({'envsync.credential': tokenDigest(token)}, async client => {
      const {rows: [row]} = await client.query(`SELECT ${stateOf} AS state, expires_at AS "expiresAt", single_open AS "singleOpen" FROM envsync_handoffs WHERE digest = $1`, [tokenDigest(token)]);
      if (!row) return {state: 'unknown'};
      if (row.state === 'expired') await client.query('UPDATE envsync_handoffs SET payload = NULL WHERE digest = $1 AND payload IS NOT NULL', [tokenDigest(token)]);
      return row.state === 'ready' ? row : {state: row.state};
    }),

    /**
     * Opens a handoff. The row is locked, so of any number of parallel opens of a single-open handoff exactly one gets
     * the payload; it is erased in the same step.
     */
    open: token => store.within({'envsync.credential': tokenDigest(token)}, async client => {
      const {rows: [row]} = await client.query(`SELECT ${stateOf} AS state, payload, expires_at AS "expiresAt", single_open AS "singleOpen" FROM envsync_handoffs WHERE digest = $1 FOR UPDATE`, [tokenDigest(token)]);
      if (!row) return {state: 'unknown'};
      if (row.state === 'expired') await client.query('UPDATE envsync_handoffs SET payload = NULL WHERE digest = $1 AND payload IS NOT NULL', [tokenDigest(token)]);
      if (row.state !== 'ready') return {state: row.state};
      await client.query(`UPDATE envsync_handoffs SET opened_at = coalesce(opened_at, now()), payload = CASE WHEN single_open THEN NULL ELSE payload END WHERE digest = $1`, [tokenDigest(token)]);
      return {state: 'ready', payload: row.payload, expiresAt: row.expiresAt};
    }),

    /** The person's own handoffs, newest first, with the state each is in. Never the payload. */
    list: userId => store.within({'envsync.user': userId}, async client => {
      const {rows} = await client.query(`SELECT id, ${stateOf} AS state, expires_at AS "expiresAt", single_open AS "singleOpen", created_at AS "createdAt"
        FROM envsync_handoffs WHERE created_by = $1 ORDER BY created_at DESC, id LIMIT 50`, [userId]);
      return rows;
    }),

    /** Withdraws one of the person's own handoffs and erases its payload. Anyone else's is the same as one that does not exist. */
    withdraw: (userId, id) => store.within({'envsync.user': userId}, async client => {
      const {rows: [row]} = await client.query('SELECT withdrawn_at FROM envsync_handoffs WHERE id = $1 AND created_by = $2 FOR UPDATE', [id, userId]);
      if (!row) return {decision: 'hide'};
      if (!row.withdrawn_at) {
        await client.query('UPDATE envsync_handoffs SET withdrawn_at = now(), payload = NULL WHERE id = $1', [id]);
        await recordAccountEvent(client, userId, {actor: await actorOf(client, userId), action: 'handoff.withdrawn', subject: {kind: 'handoff', id}});
      }
      return {decision: 'allow'};
    }),

    /** The retention job: erases every expired payload, then removes the markers a week after expiry. */
    sweep: () => store.within({'envsync.handoffs': 'sweep'}, async client => {
      await client.query('UPDATE envsync_handoffs SET payload = NULL WHERE expires_at <= now() AND payload IS NOT NULL');
      await client.query("DELETE FROM envsync_handoffs WHERE expires_at < now() - interval '7 days'");
    }),
  };
}
