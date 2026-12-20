import {matchStep, newSecret} from './totp.mjs';

/** Authenticator setup needs the key file, and there is none. */
export class FactorsUnavailable extends Error {
  constructor() {
    super('Authenticator setup needs a key file.');
    this.name = 'FactorsUnavailable';
  }
}

/** Whether the person now has any second factor, kept on their row so the sign-in step need not look further. */
export async function refreshHasFactor(client, userId) {
  await client.query('UPDATE envsync_users SET has_factor = EXISTS (SELECT 1 FROM envsync_totp WHERE user_id = $1 AND secret IS NOT NULL) WHERE id = $1', [userId]);
}

/**
 * Second factors in PostgreSQL. Each secret is sealed for its owner, so it opens only for that person's row.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {import('./keyring.mjs').Keyring | null} keyring null when there is no key file
 * @param {() => number} [now] milliseconds, for tests
 */
export function postgresFactors(store, keyring, now = Date.now) {
  const context = (userId, name) => ({purpose: 'totp', scope: userId, name});
  const mine = userId => ({'envsync.user': userId});
  const need = () => {
    if (!keyring) throw new FactorsUnavailable();
    return keyring;
  };
  return {
    /** Whether authenticator setup can be offered at all. */
    available: Boolean(keyring),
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
      confirm(userId, code) {
        const ring = need();
        return store.within(mine(userId), async client => {
          const {rows: [row]} = await client.query('SELECT pending FROM envsync_totp WHERE user_id = $1 AND pending IS NOT NULL FOR UPDATE', [userId]);
          if (!row) return 'none';
          const step = matchStep(ring.open(row.pending, context(userId, 'pending')), code, now());
          if (step === null) return 'wrong';
          await client.query('UPDATE envsync_totp SET secret = $2, pending = NULL, last_step = $3 WHERE user_id = $1',
            [userId, ring.seal(ring.open(row.pending, context(userId, 'pending')), context(userId, 'secret')), step]);
          await refreshHasFactor(client, userId);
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
      remove: userId => store.within(mine(userId), async client => {
        const {rowCount} = await client.query('DELETE FROM envsync_totp WHERE user_id = $1', [userId]);
        await refreshHasFactor(client, userId);
        return rowCount === 1;
      }),
    },
  };
}
