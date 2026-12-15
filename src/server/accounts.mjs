import {randomUUID} from 'node:crypto';
import {codeDigest, normalizeCode} from './operator.mjs';

/** The address as people type it: trimmed and lower-case. Null when it cannot be an email address. */
export function normalizeEmail(text) {
  if (typeof text !== 'string') return null;
  const email = text.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) ? email : null;
}

/** The sign-in address is already used by another password account. */
export class AddressTaken extends Error {}

const setUser = (client, id) => client.query("SELECT set_config('envsync.user', $1, true)", [id]);

/**
 * People and passwords in PostgreSQL. Each operation opens exactly the scopes it needs: the sign-in
 * address (to find one person), the code digest (to spend one code) and then that person's own rows.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresPeople(store) {
  /** Replaces or creates the password, and ends the person's sessions except `keep` (a digest). */
  async function savePassword(client, userId, hash, keep = null) {
    await client.query(`
      INSERT INTO envsync_credentials(user_id, password_hash) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, changed_at = now()`, [userId, hash]);
    const {rowCount} = await client.query(
      'DELETE FROM envsync_sessions WHERE user_id = $1 AND ($2::text IS NULL OR digest <> $2)', [userId, keep]);
    return rowCount ?? 0;
  }
  /** Spends a code: true exactly once, however many requests race for it. */
  async function spend(client, purpose, plain) {
    const {rows} = await client.query(`DELETE FROM envsync_challenges WHERE digest = $1 AND purpose = $2 AND expires_at > now()
      RETURNING user_id AS "userId", data`, [codeDigest(purpose, plain), purpose]);
    return rows[0] ?? null;
  }
  const credential = (purpose, plain) => ({'envsync.credential': codeDigest(purpose, plain)});

  return {
    /** The person whose password sign-in address this is, with their stored hash; null when none. */
    findByAddress: email => store.within({'envsync.login': email}, async client => {
      const {rows: [user]} = await client.query('SELECT id, name FROM envsync_users WHERE sign_in_email = $1', [email]);
      if (!user) return null;
      await setUser(client, user.id);
      const {rows: [stored]} = await client.query('SELECT password_hash AS hash FROM envsync_credentials WHERE user_id = $1', [user.id]);
      return {id: user.id, name: user.name, hash: stored?.hash ?? null};
    }),

    /** Sets a new password and ends every other session. `keep` is the digest of the session to leave alone. */
    setPassword: (userId, hash, keep = null) => store.within({'envsync.user': userId}, client => savePassword(client, userId, hash, keep)),

    /** Whether a code is live, without spending it. */
    async codeLive(purpose, code) {
      const plain = normalizeCode(code);
      if (!plain) return false;
      return store.within(credential(purpose, plain), async client => {
        const {rowCount} = await client.query('SELECT 1 FROM envsync_challenges WHERE digest = $1 AND purpose = $2 AND expires_at > now()',
          [codeDigest(purpose, plain), purpose]);
        return rowCount === 1;
      });
    },

    /**
     * Creates a person with a password. With a setup `code` the code is spent in the same transaction, so a
     * clash on the address leaves it usable and two people racing for one code cannot both succeed.
     * Returns the new id (and the organizations the code names), or null when the code is not live.
     * @param {{email: string, name: string, hash: string, code?: string | null}} input
     */
    async register({email, name, hash, code = null}) {
      const plain = code === null ? null : normalizeCode(code);
      if (code !== null && !plain) return null;
      const id = randomUUID();
      const scope = {'envsync.user': id, ...(plain ? credential('setup', plain) : {})};
      return store.within(scope, async client => {
        let organizations = [];
        if (plain) {
          const spent = await spend(client, 'setup', plain);
          if (!spent) return null;
          organizations = spent.data?.organizations ?? [];
        }
        try {
          await client.query('INSERT INTO envsync_users(id, email, sign_in_email, name) VALUES ($1, $2, $2, $3)', [id, email, name]);
        } catch (error) {
          if (error?.code !== '23505') throw error;
          throw new AddressTaken();
        }
        await client.query('INSERT INTO envsync_credentials(user_id, password_hash) VALUES ($1, $2)', [id, hash]);
        return {id, organizations};
      });
    },

    /**
     * Spends a recovery code, sets the new password and ends all of that person's sessions.
     * Returns the person's id, or null when the code is not live.
     */
    async recover({code, hash}) {
      const plain = normalizeCode(code);
      if (!plain) return null;
      return store.within(credential('recovery', plain), async client => {
        const spent = await spend(client, 'recovery', plain);
        if (!spent?.userId) return null;
        await setUser(client, spent.userId);
        await savePassword(client, spent.userId, hash);
        return spent.userId;
      });
    },
  };
}
