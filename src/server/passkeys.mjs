import {generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse} from '@simplewebauthn/server';
import {codeDigest} from './operator.mjs';
import {keepLastFactor, recordFactorEvent, refreshHasFactor} from './factors.mjs';

/** A person may keep at most this many passkeys. */
export const passkeyLimit = 10;
/** A challenge is answered within this many seconds, and only once. */
const challengeSeconds = 300;
const nameLength = 60;

/** The row a challenge is kept in: the digest of what it belongs to (a person, a waiting sign-in or a session). */
const challengeDigest = key => codeDigest('passkey', key);

/** A name a person gave, trimmed and short; empty when there is none. */
export function passkeyName(text) {
  return typeof text === 'string' ? [...text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, nameLength).join('') : '';
}

/**
 * Passkeys in PostgreSQL, as a second factor. The browser makes and uses them; this keeps the public half, hands out
 * one-time challenges and checks what comes back with @simplewebauthn/server. A challenge is spent the moment it is
 * read, so a response can be tried against it once.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {{origin: string, name?: string}} site the address the dashboard is served from: its host is the passkey's relying party
 */
export function postgresPasskeys(store, {origin, name = 'EnvSync'}) {
  const rpID = new URL(origin).hostname;
  const mine = userId => ({'envsync.user': userId});
  const scoped = (userId, key) => ({'envsync.user': userId, 'envsync.credential': challengeDigest(key)});

  /** Keeps a challenge for `key`, replacing any older one. */
  const keep = (userId, key, challenge) => store.within(scoped(userId, key), async client => {
    await client.query('DELETE FROM envsync_challenges WHERE digest = $1', [challengeDigest(key)]);
    await client.query(`INSERT INTO envsync_challenges(digest, purpose, user_id, data, expires_at)
      VALUES ($1, 'passkey', $2, $3, now() + make_interval(secs => $4)) ON CONFLICT (digest) DO NOTHING`, [challengeDigest(key), userId, {challenge}, challengeSeconds]);
  });
  /** The challenge kept for `key`, read once: null when there is none or it ran out. */
  const spend = (userId, key) => store.within(scoped(userId, key), async client => {
    const {rows: [row]} = await client.query("DELETE FROM envsync_challenges WHERE digest = $1 AND purpose = 'passkey' AND expires_at > now() RETURNING data", [challengeDigest(key)]);
    return typeof row?.data?.challenge === 'string' ? row.data.challenge : null;
  });
  const listed = (client, userId) => client.query(`SELECT id, name, transports, device_type AS "deviceType", backed_up AS "backedUp",
    created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM envsync_passkeys WHERE user_id = $1 ORDER BY created_at, id`, [userId]);

  return {
    limit: passkeyLimit,
    /** The person's passkeys, oldest first. Nothing here can sign anyone in. */
    list: userId => store.within(mine(userId), async client => (await listed(client, userId)).rows),
    /** How many passkeys the person has. */
    count: userId => store.within(mine(userId), async client => (await client.query('SELECT count(*)::int AS n FROM envsync_passkeys WHERE user_id = $1', [userId])).rows[0].n),

    /** What the browser needs to make a passkey for this person, or null when they have as many as are allowed. */
    async beginRegistration(userId, {account, displayName = ''}) {
      const existing = await store.within(mine(userId), async client => (await client.query('SELECT id, transports FROM envsync_passkeys WHERE user_id = $1', [userId])).rows);
      if (existing.length >= passkeyLimit) return null;
      const options = await generateRegistrationOptions({
        rpName: name, rpID, userName: account, userDisplayName: displayName || account, userID: Buffer.from(userId),
        attestationType: 'none',
        excludeCredentials: existing.map(row => ({id: row.id, transports: row.transports})),
        authenticatorSelection: {residentKey: 'discouraged', userVerification: 'preferred'},
      });
      await keep(userId, 'register:' + userId, options.challenge);
      return options;
    },

    /**
     * Finishes registration with what the browser made. 'added', 'wrong' (no challenge, a response that does not check, or
     * one for another site), 'exists' (that passkey is already someone's) or 'limit'.
     */
    async finishRegistration(userId, response, label, address = null) {
      const challenge = await spend(userId, 'register:' + userId);
      if (!challenge) return {result: 'wrong'};
      let verified;
      try {
        verified = await verifyRegistrationResponse({response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false});
      } catch {
        return {result: 'wrong'};
      }
      if (!verified.verified) return {result: 'wrong'};
      const {credential, credentialDeviceType, credentialBackedUp} = verified.registrationInfo;
      return store.within(mine(userId), async client => {
        // The person's row is locked, so two registrations at once cannot both take the last place.
        await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
        const {rows: [{n}]} = await client.query('SELECT count(*)::int AS n FROM envsync_passkeys WHERE user_id = $1', [userId]);
        if (n >= passkeyLimit) return {result: 'limit'};
        const {rows: [first]} = await client.query('SELECT NOT has_factor AS first FROM envsync_users WHERE id = $1', [userId]);
        const name = passkeyName(label) || 'Passkey ' + (n + 1);
        const {rowCount} = await client.query(`INSERT INTO envsync_passkeys(id, user_id, public_key, counter, transports, name, device_type, backed_up)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
        [credential.id, userId, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? [], name, credentialDeviceType, credentialBackedUp]);
        if (!rowCount) return {result: 'exists'};
        await refreshHasFactor(client, userId);
        await recordFactorEvent(client, userId, 'factor.added', {kind: 'factor', id: 'passkey', label: name}, address);
        return {result: 'added', first: first?.first === true};
      });
    },

    /** Removes one passkey. True when it was the person's. */
    remove: (userId, id, address = null) => store.within(mine(userId), async client => {
      // Removals of one person's factors run one after the other, so each sees what the last one left.
      await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
      const {rows: [gone]} = await client.query('DELETE FROM envsync_passkeys WHERE id = $1 AND user_id = $2 RETURNING name', [String(id).slice(0, 1024), userId]);
      await refreshHasFactor(client, userId);
      await keepLastFactor(client, userId);
      if (gone) await recordFactorEvent(client, userId, 'factor.removed', {kind: 'factor', id: 'passkey', label: gone.name}, address);
      return Boolean(gone);
    }),

    /**
     * What the browser needs to use one of the person's passkeys, kept under `key` (a waiting sign-in or a session).
     * Null when they have none.
     */
    async beginAssertion(userId, key) {
      const rows = await store.within(mine(userId), async client => (await client.query('SELECT id, transports FROM envsync_passkeys WHERE user_id = $1', [userId])).rows);
      if (!rows.length) return null;
      const options = await generateAuthenticationOptions({rpID, userVerification: 'preferred', allowCredentials: rows.map(row => ({id: row.id, transports: row.transports}))});
      await keep(userId, 'assert:' + key, options.challenge);
      return options;
    },

    /** Whether the response is a good use of one of this person's passkeys for the challenge kept under `key`. Once only. */
    async assert(userId, key, response) {
      const challenge = await spend(userId, 'assert:' + key);
      if (!challenge || typeof response?.id !== 'string') return false;
      const row = await store.within(mine(userId), async client => (await client.query(
        'SELECT public_key, counter, transports FROM envsync_passkeys WHERE id = $1 AND user_id = $2', [response.id, userId])).rows[0]);
      if (!row) return false;
      let verified;
      try {
        verified = await verifyAuthenticationResponse({
          response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
          credential: {id: response.id, publicKey: new Uint8Array(row.public_key), counter: Number(row.counter), transports: row.transports},
        });
      } catch {
        return false;
      }
      if (!verified.verified) return false;
      // The counter moves only forward, and only from the value that was checked, so one use cannot be applied twice.
      return store.within(mine(userId), async client => {
        const {rowCount} = await client.query('UPDATE envsync_passkeys SET counter = $3, last_used_at = now() WHERE id = $1 AND user_id = $2 AND counter = $4',
          [response.id, userId, verified.authenticationInfo.newCounter, row.counter]);
        return rowCount === 1;
      });
    },
  };
}
