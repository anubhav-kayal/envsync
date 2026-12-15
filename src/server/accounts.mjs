import {randomUUID} from 'node:crypto';
import {addressBucket, clientAddress} from './client-address.mjs';
import {bucketKey, rules} from './limits.mjs';
import {codeDigest, normalizeCode} from './operator.mjs';
import {checkPassword, PasswordBusy, PasswordRejected} from './passwords.mjs';
import {changeProblem, clearedSessionCookie, readCookie, sessionCookie, sessionCookieName} from './sessions.mjs';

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

    /** Replaces a hash made with older parameters. Unlike a password change it leaves every session alone. */
    upgradeHash: (userId, hash) => store.within({'envsync.user': userId}, client =>
      client.query('UPDATE envsync_credentials SET password_hash = $2 WHERE user_id = $1', [userId, hash])),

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

const clip = (value, size) => String(value ?? '').slice(0, size);

/**
 * The password routes of accounts mode: sign in, sign out, register and recover. Every change checks the
 * origin first. Failures are counted before anything is revealed, and a wrong password and an unknown
 * address answer identically, after the same amount of hashing work.
 * @param {{people: ReturnType<typeof postgresPeople>, sessions: {create(userId: string, details?: object): Promise<string>, end(token: string | undefined): Promise<void>},
 *   hasher: ReturnType<typeof import('./passwords.mjs').createPasswordHasher>,
 *   limits: {check(key: string): Promise<number>, fail(key: string, rule: object): Promise<number>, clear(key: string): Promise<void>},
 *   origin: string, trustedProxies: {trusts(address: string): boolean} | undefined, signup: 'invite' | 'open',
 *   onSignOut?: (request: object) => void}} options
 */
export function createAccounts({people, sessions, hasher, limits, origin, trustedProxies, signup, onSignOut}) {
  /** Starts a session and answers with its cookie. Any session this browser already had ends first. */
  async function startSession(request, response, userId, status, body, reply) {
    await sessions.end(readCookie(request, sessionCookieName));
    const token = await sessions.create(userId, {label: clip(request.headers['user-agent'], 200), address: clientAddress(request, trustedProxies)});
    reply(response, status, body, 'application/json', {'set-cookie': sessionCookie(token)});
  }

  return {
    signup,
    /** Answers the account routes and returns true; returns false for any other request. */
    async route({request, response, url, parseBody, reply, problem}) {
      const path = url.pathname;
      if (request.method !== 'POST' || !['/auth/password', '/auth/register', '/auth/recover', '/auth/logout'].includes(path)) return false;
      const refuse = (status, title, code, headers = {}) => problem(response, status, title, headers, code);
      const busy = () => refuse(429, 'Too many sign-ins are being checked. Try again shortly.', 'busy', {'retry-after': '2'});
      const wait = seconds => refuse(429, 'Too many attempts', 'limited', {'retry-after': String(seconds)});
      const blocked = found => {
        if (found) refuse(found.status, found.title, found.code);
        return Boolean(found);
      };

      if (path === '/auth/logout') {
        if (blocked(changeProblem(request, origin, {json: false}))) return true;
        await sessions.end(readCookie(request, sessionCookieName));
        onSignOut?.(request);
        response.writeHead(303, {location: '/', 'set-cookie': clearedSessionCookie(), 'cache-control': 'no-store'});
        response.end();
        return true;
      }

      if (blocked(changeProblem(request, origin))) return true;
      let input;
      try {
        input = await parseBody(request);
      } catch {
        input = null;
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        refuse(400, 'Send a JSON object', 'body');
        return true;
      }
      const place = addressBucket(clientAddress(request, trustedProxies));
      const email = normalizeEmail(input.email);
      const password = typeof input.password === 'string' ? input.password : '';
      const tooLong = Buffer.byteLength(password) > 256;

      if (path === '/auth/password') {
        const keyed = String(input.email ?? '').trim().toLowerCase().slice(0, 254);
        const pair = bucketKey('signin-pair', keyed, place);
        /** @type {[string, {max: number, window: number, block: number}][]} */
        const buckets = [[pair, rules.password], [bucketKey('signin-account', keyed), rules.account], [bucketKey('signin-address', place), rules.address]];
        let seconds = 0;
        for (const [key] of buckets) seconds = Math.max(seconds, await limits.check(key));
        if (seconds) {
          wait(seconds);
          return true;
        }
        let good = false;
        let person = null;
        try {
          person = email && !tooLong ? await people.findByAddress(email) : null;
          // The same work happens for a missing account, a missing password and a wrong one.
          good = !tooLong && await hasher.verify(password, person?.hash) && Boolean(person);
        } catch (error) {
          if (error instanceof PasswordBusy) {
            busy();
            return true;
          }
          throw error;
        }
        if (!good || !person) {
          let after = 0;
          for (const [key, rule] of buckets) after = Math.max(after, await limits.fail(key, rule));
          if (after) wait(after);
          else refuse(401, 'Email or password is incorrect', 'credentials');
          return true;
        }
        // A success clears only this pair, so it cannot be used to wipe the counts of other attempts.
        await limits.clear(pair);
        if (hasher.needsRehash(person.hash)) {
          try {
            await people.upgradeHash(person.id, await hasher.hash(password));
          } catch {
            // Keeping the old hash is safe; it is upgraded at the next sign-in.
          }
        }
        await startSession(request, response, person.id, 200, {ok: true}, reply);
        return true;
      }

      // Register and recover both spend a code and set a password.
      const counted = bucketKey('code-address', place);
      const attempts = bucketKey('register-address', place);
      const refused = async (status, title, code) => {
        const after = await limits.fail(counted, rules.address);
        if (after) wait(after);
        else refuse(status, title, code);
      };
      const held = Math.max(await limits.check(counted), await limits.check(attempts));
      if (held) {
        wait(held);
        return true;
      }
      try {
        checkPassword(password);
      } catch (error) {
        if (!(error instanceof PasswordRejected)) throw error;
        refuse(400, error.message, 'password');
        return true;
      }

      if (path === '/auth/recover') {
        if (!(await people.codeLive('recovery', input.code))) {
          await refused(401, 'That code is not valid', 'code');
          return true;
        }
        let hash;
        try {
          hash = await hasher.hash(password);
        } catch (error) {
          if (!(error instanceof PasswordBusy)) throw error;
          busy();
          return true;
        }
        if (!await people.recover({code: input.code, hash})) {
          await refused(401, 'That code is not valid', 'code');
          return true;
        }
        reply(response, 200, {ok: true});
        return true;
      }

      // Registration: a setup code, or open sign-up when the operator has chosen it.
      const withCode = input.code !== undefined && input.code !== null && input.code !== '';
      if (!withCode && signup !== 'open') {
        refuse(403, 'Registration needs a setup code or an invitation', 'invite_only');
        return true;
      }
      if (!email) {
        refuse(400, 'Enter a valid email address', 'email');
        return true;
      }
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if ([...name].length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        refuse(400, 'Use a name of at most 100 characters', 'name');
        return true;
      }
      const spent = await limits.fail(attempts, rules.register);
      if (spent) {
        wait(spent);
        return true;
      }
      if (withCode && !(await people.codeLive('setup', input.code))) {
        await refused(401, 'That code is not valid', 'code');
        return true;
      }
      let created;
      try {
        created = await people.register({email, name, hash: await hasher.hash(password), code: withCode ? input.code : null});
      } catch (error) {
        if (error instanceof PasswordBusy) {
          busy();
          return true;
        }
        if (error instanceof AddressTaken) {
          refuse(409, 'That address is already registered', 'address_taken');
          return true;
        }
        throw error;
      }
      if (!created) {
        await refused(401, 'That code is not valid', 'code');
        return true;
      }
      await startSession(request, response, created.id, 201, {ok: true}, reply);
      return true;
    },
  };
}
