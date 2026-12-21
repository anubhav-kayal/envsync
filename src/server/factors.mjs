import {recordAccountEvent} from './activity.mjs';
import {codeDigest, newCode, normalizeCode} from './operator.mjs';
import {personPrincipal} from './principal.mjs';
import {newToken} from './sessions.mjs';
import {matchStep, newSecret} from './totp.mjs';

/** How many recovery codes are issued at a time, and the count at or under which a person is warned to renew them. */
export const recoveryCount = 8;
export const recoveryLow = 2;
const secondDigest = token => codeDigest('second-step', String(token));
const recoveryDigest = plain => codeDigest('factor-recovery', plain);

/** Authenticator setup needs the key file, and there is none. */
export class FactorsUnavailable extends Error {
  constructor() {
    super('Authenticator setup needs a key file.');
    this.name = 'FactorsUnavailable';
  }
}

/** An organization the person belongs to requires a second factor, so their last one stays. `organizations` names them. */
export class FactorRequired extends Error {
  /** @param {string[]} organizations */
  constructor(organizations) {
    super('An organization requires a second factor.');
    this.name = 'FactorRequired';
    this.organizations = organizations;
  }
}

/**
 * Refuses, by throwing inside the caller's transaction so the removal is undone, when the person has no factor left and
 * belongs to an organization that requires one. Leaving the organization comes first, and never needs a factor.
 */
export async function keepLastFactor(client, userId) {
  const {rows: [user]} = await client.query('SELECT has_factor FROM envsync_users WHERE id = $1', [userId]);
  if (user?.has_factor) return;
  const {rows} = await client.query(`SELECT o.name FROM envsync_organizations o JOIN envsync_members m ON m.organization_id = o.id
    WHERE m.user_id = $1 AND o.require_second_factor ORDER BY o.name`, [userId]);
  if (rows.length) throw new FactorRequired(rows.map(row => row.name));
}

/**
 * Writes a change of a person's second factors in their own security record, in the transaction that makes it. The
 * subject says which factor (never a secret or a code) and the actor is the person.
 * @param {import('pg').PoolClient} client
 * @param {string} userId
 * @param {'factor.added' | 'factor.removed' | 'recovery.renewed'} action
 * @param {{kind: string, id: string, label?: string}} subject
 * @param {string | null} [address]
 */
export async function recordFactorEvent(client, userId, action, subject, address = null) {
  const {rows: [user]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
  await recordAccountEvent(client, userId, {actor: personPrincipal(userId, user?.name), action, subject, address});
}

/** Whether the person now has any second factor, kept on their row so the sign-in step need not look further. */
export async function refreshHasFactor(client, userId) {
  const {rows: [row]} = await client.query('UPDATE envsync_users SET has_factor = EXISTS (SELECT 1 FROM envsync_totp WHERE user_id = $1 AND secret IS NOT NULL) OR EXISTS (SELECT 1 FROM envsync_passkeys WHERE user_id = $1) WHERE id = $1 RETURNING has_factor', [userId]);
  // Recovery codes back up a factor; with none left they would be a way in on their own.
  if (row && !row.has_factor) await client.query('DELETE FROM envsync_recovery_codes WHERE user_id = $1', [userId]);
}

/**
 * Second factors in PostgreSQL. Each secret is sealed for its owner, so it opens only for that person's row.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {import('./keyring.mjs').Keyring | null} keyring null when there is no key file
 * @param {() => number} [now] milliseconds, for tests
 * @param {ReturnType<typeof import('./passkeys.mjs').postgresPasskeys>} [passkeys] passkeys, when the server knows its own address
 */
export function postgresFactors(store, keyring, now = Date.now, passkeys = undefined) {
  const context = (userId, name) => ({purpose: 'totp', scope: userId, name});
  const mine = userId => ({'envsync.user': userId});
  const need = () => {
    if (!keyring) throw new FactorsUnavailable();
    return keyring;
  };
  return {
    /** Whether authenticator setup can be offered at all. */
    available: Boolean(keyring),
    /** Passkeys; they need the site's address but no key file. Undefined where that is not known. */
    passkeys,
    totp: {
      /** Whether the person has an authenticator, and whether a setup is waiting for its first code. */
      status: userId => store.within(mine(userId), async client => {
        const {rows: [row]} = await client.query('SELECT secret IS NOT NULL AS enabled, pending IS NOT NULL AS waiting FROM envsync_totp WHERE user_id = $1', [userId]);
        return {enabled: row?.enabled ?? false, waiting: row?.waiting ?? false};
      }),

      /**
       * Starts setup: a new secret, sealed and kept as pending, returned once so the app can be given it. A setup
       * already waiting is replaced. Null when an authenticator is already confirmed: remove it first.
       */
      begin(userId) {
        const ring = need();
        const secret = newSecret();
        return store.within(mine(userId), async client => {
          const sealed = ring.seal(secret, context(userId, 'pending'));
          const {rowCount} = await client.query(`
            INSERT INTO envsync_totp(user_id, pending) VALUES ($1, $2)
            ON CONFLICT (user_id) DO UPDATE SET pending = EXCLUDED.pending WHERE envsync_totp.secret IS NULL`, [userId, sealed]);
          return rowCount === 1 ? secret : null;
        });
      },

      /**
       * Finishes setup with the first code from the app. 'done', 'wrong' or 'none' when no setup is waiting.
       * Two requests with the same code cannot both finish it, and the code cannot be used again to sign in.
       */
      confirm(userId, code, address = null) {
        const ring = need();
        return store.within(mine(userId), async client => {
          await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
          const {rows: [row]} = await client.query('SELECT pending FROM envsync_totp WHERE user_id = $1 AND pending IS NOT NULL FOR UPDATE', [userId]);
          if (!row) return 'none';
          const step = matchStep(ring.open(row.pending, context(userId, 'pending')), code, now());
          if (step === null) return 'wrong';
          await client.query('UPDATE envsync_totp SET secret = $2, pending = NULL, last_step = $3 WHERE user_id = $1',
            [userId, ring.seal(ring.open(row.pending, context(userId, 'pending')), context(userId, 'secret')), step]);
          await refreshHasFactor(client, userId);
          await recordFactorEvent(client, userId, 'factor.added', {kind: 'factor', id: 'authenticator', label: 'Authenticator app'}, address);
          return 'done';
        });
      },

      /**
       * Checks a code from the app. True only the first time a step's code is used: the newest accepted step is
       * recorded in the same statement that decides, so parallel requests with one code cannot both pass.
       */
      verify(userId, code) {
        const ring = need();
        return store.within(mine(userId), async client => {
          const {rows: [row]} = await client.query('SELECT secret FROM envsync_totp WHERE user_id = $1 AND secret IS NOT NULL', [userId]);
          if (!row) return false;
          const step = matchStep(ring.open(row.secret, context(userId, 'secret')), code, now());
          if (step === null) return false;
          const {rowCount} = await client.query('UPDATE envsync_totp SET last_step = $2 WHERE user_id = $1 AND secret IS NOT NULL AND last_step < $2', [userId, step]);
          return rowCount === 1;
        });
      },

      /** Removes the authenticator and any setup waiting. True when there was one. */
      remove: (userId, address = null) => store.within(mine(userId), async client => {
        // Removals of one person's factors run one after the other, so each sees what the last one left.
        await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
        const {rows: [gone]} = await client.query('DELETE FROM envsync_totp WHERE user_id = $1 RETURNING secret IS NOT NULL AS confirmed', [userId]);
        await refreshHasFactor(client, userId);
        await keepLastFactor(client, userId);
        // A setup that was never confirmed was not a factor, so removing it is not recorded.
        if (gone?.confirmed) await recordFactorEvent(client, userId, 'factor.removed', {kind: 'factor', id: 'authenticator', label: 'Authenticator app'}, address);
        return Boolean(gone);
      }),
    },
    /** What the person can answer a second step with, in the order to offer them. Recovery codes only back up another factor. */
    methods: userId => store.within(mine(userId), async client => {
      const {rows: [row]} = await client.query(`SELECT EXISTS (SELECT 1 FROM envsync_totp WHERE user_id = $1 AND secret IS NOT NULL) AS authenticator,
        EXISTS (SELECT 1 FROM envsync_passkeys WHERE user_id = $1) AS passkey`, [userId]);
      return [...row.authenticator ? ['authenticator'] : [], ...row.passkey ? ['passkey'] : [], 'recovery'];
    }),
    /** Whether the person must pass a second step to sign in. */
    hasFactor: userId => store.within(mine(userId), async client => {
      const {rows: [row]} = await client.query('SELECT has_factor FROM envsync_users WHERE id = $1', [userId]);
      return row?.has_factor === true;
    }),
    /**
     * A sign-in that has passed its first step and waits, ten minutes, for the second. It is a challenge row under a
     * secret the browser holds in its own cookie, never a session, so it opens nothing but the second step itself.
     * `after` is what the page needs once the person is in, such as where to go; it holds nothing private.
     */
    secondStep: {
      /** Returns the secret for the cookie. With `passwordHash` nothing is made unless it is still the person's hash; then null. */
      async start(userId, {after = {}, passwordHash = undefined} = {}) {
        const token = newToken();
        const made = await store.within({'envsync.user': userId, 'envsync.credential': secondDigest(token)}, async client => {
          if (passwordHash !== undefined) {
            const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1 AND password_hash = $2 FOR SHARE', [userId, passwordHash]);
            if (rowCount !== 1) return false;
          }
          await client.query(`INSERT INTO envsync_challenges(digest, purpose, user_id, data, expires_at)
            VALUES ($1, 'second-step', $2, $3, now() + make_interval(secs => 600))`, [secondDigest(token), userId, {after}]);
          return true;
        });
        return made ? token : null;
      },
      /** Who is waiting under this secret, or null. */
      peek: token => store.within({'envsync.credential': secondDigest(token)}, async client => {
        const {rows: [row]} = await client.query("SELECT user_id AS \"userId\", data FROM envsync_challenges WHERE digest = $1 AND purpose = 'second-step' AND expires_at > now()", [secondDigest(token)]);
        return row ? {userId: row.userId, after: row.data?.after ?? {}} : null;
      }),
      /** Ends the wait and says who it was for: once only, however many requests race for it. Null when it is gone. */
      spend: token => store.within({'envsync.credential': secondDigest(token)}, async client => {
        const {rows: [row]} = await client.query("DELETE FROM envsync_challenges WHERE digest = $1 AND purpose = 'second-step' AND expires_at > now() RETURNING user_id AS \"userId\", data", [secondDigest(token)]);
        return row ? {userId: row.userId, after: row.data?.after ?? {}} : null;
      }),
    },
    recovery: {
      /**
       * Replaces every recovery code with eight new ones and returns them, once: only digests are kept. Null when
       * the person has no second factor, because codes without one would be a way in on their own.
       */
      regenerate: (userId, address = null) => store.within(mine(userId), async client => {
        const {rows: [user]} = await client.query('SELECT has_factor FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
        if (!user?.has_factor) return null;
        const codes = Array.from({length: recoveryCount}, newCode);
        await client.query('DELETE FROM envsync_recovery_codes WHERE user_id = $1', [userId]);
        for (const code of codes) await client.query('INSERT INTO envsync_recovery_codes(digest, user_id) VALUES ($1, $2)', [recoveryDigest(normalizeCode(code)), userId]);
        await recordFactorEvent(client, userId, 'recovery.renewed', {kind: 'factor', id: 'recovery', label: 'Recovery codes'}, address);
        return codes;
      }),

      /** How many codes are left, and whether that is few enough to warn about. Zero codes issued is not low. */
      remaining: userId => store.within(mine(userId), async client => {
        const {rows: [row]} = await client.query('SELECT count(*) FILTER (WHERE used_at IS NULL)::int AS left, count(*)::int AS issued FROM envsync_recovery_codes WHERE user_id = $1', [userId]);
        return {left: row.left, low: row.issued > 0 && row.left <= recoveryLow};
      }),

      /** Spends one code. True exactly once, however many requests race for it. */
      spend: (userId, code) => store.within(mine(userId), async client => {
        const plain = normalizeCode(code);
        if (!plain) return false;
        const {rowCount} = await client.query('UPDATE envsync_recovery_codes SET used_at = now() WHERE user_id = $1 AND digest = $2 AND used_at IS NULL', [userId, recoveryDigest(plain)]);
        return rowCount === 1;
      }),
    },
  };
}
