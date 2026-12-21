import {createHash, randomBytes} from 'node:crypto';
import {sessionExpired} from './people-schema.mjs';

/** The same cookie name and path as the in-memory OIDC session it succeeds. */
export const sessionCookieName = '__Host-envsync';
/** A session ends after 12 hours without use, and after seven days whatever its use. */
export const idleSeconds = 12 * 3600;
export const absoluteSeconds = 7 * 24 * 3600;
/** Changing a password, linking or removing a sign-in method and, later, creating keys, transferring ownership and deleting an organization need a sign-in this recent. */
export const recentSeconds = 600;

/**
 * Null when the person proved who they are in the last ten minutes (signing in again counts, and so does
 * re-entering a password), otherwise the answer to give. For a provider sign-in this is only as strong as
 * the provider's own session, which may let the person straight back in.
 * @param {{authenticatedAt: Date | string} | null} session
 */
export function recentProblem(session, now = Date.now()) {
  const at = session ? new Date(session.authenticatedAt).getTime() : NaN;
  if (now - at < recentSeconds * 1000 && at <= now + 60000) return null;
  return {status: 403, code: 'recent_signin', title: 'Sign in again to do this'};
}

/** A second-factor check (Verify) holds for this long, on the one session that passed it. */
export const verifySeconds = 600;

/**
 * Null when this session passed a second-factor check that has not run out, otherwise the answer to give. Only the
 * session that was verified is affected: the time is kept on its own row.
 * @param {{verifiedUntil?: Date | string | null} | null} session
 */
export function verifiedProblem(session, now = Date.now()) {
  const until = session?.verifiedUntil ? new Date(session.verifiedUntil).getTime() : NaN;
  if (until > now) return null;
  return {status: 403, code: 'verify_required', title: 'Check it is you with your second factor to do this'};
}

/** The seen time is written at most this often, so reading a page does not write a row each time. */
const touchSeconds = 60;

/** A new random 256-bit secret for a cookie. Only its digest is ever stored. */
export const newToken = () => randomBytes(32).toString('base64url');

/** What the database holds for a cookie or one-time code: the SHA-256 of its text, in hex. */
export const tokenDigest = token => createHash('sha256').update(String(token)).digest('hex');

/** The value of one cookie, or undefined. */
export function readCookie(request, name) {
  const match = (request.headers.cookie ?? '').split(';').map(value => value.trim())
    .find(value => value.startsWith(name + '='));
  return match?.slice(name.length + 1);
}

/** A cookie that cannot be read by scripts, is sent only over https, and is not sent on cross-site posts. */
export const sessionCookie = (token, seconds = absoluteSeconds) =>
  sessionCookieName + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;

export const clearedSessionCookie = () => sessionCookie('', 0);

/**
 * A page of the dashboard a person may be sent back to after signing in: a fragment route of letters, digits,
 * dot, hyphen, underscore and slash, such as "#/projects/billing". Anything else, including a path, another
 * address or a longer value, is not one: null. A handoff link is never one: its key must stay in the browser. It is the pattern the dashboard itself accepts.
 */
export function returnRoute(value) {
  return typeof value === 'string' && value.length <= 200 && /^#\/(?!handoff\/)[\w\-./]*$/.test(value) ? value : null;
}

/**
 * The check every cookie-authenticated change must pass before anything else is read: the Origin header
 * must equal the configured origin exactly (a missing one fails), and a JSON route must say it carries JSON.
 * Returns null when the request may go on, or the status, code and title to answer with.
 * @param {{headers: Record<string, string | string[] | undefined>}} request
 * @param {string} origin the canonical origin, for example https://envsync.example.org
 * @param {{json?: boolean}} [options] json: false for a change that carries no body
 */
export function changeProblem(request, origin, {json = true} = {}) {
  if (request.headers.origin !== origin) return {status: 403, code: 'origin', title: 'This request did not come from EnvSync'};
  if (json) {
    const type = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return {status: 415, code: 'content_type', title: 'Send JSON'};
  }
  return null;
}

/**
 * Sessions in PostgreSQL. The cookie is a random secret; the row is found by its digest, and the
 * row policies open exactly that row for the `credential` scope or a person's own rows for the `user` scope.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresSessions(store) {
  return {
    /**
     * Starts a session for a person and returns the cookie secret. `authenticatedAt` is when they proved
     * who they are, which the recent-sign-in rule reads; it defaults to now.
     * @param {string} userId
     * With `passwordHash` the session is made only while that is still the person's stored password hash:
     * the credentials row is locked in the same transaction, so a password change cannot slip in between
     * checking the password and starting the session (a change that follows ends this session too).
     * Returns null, and makes nothing, when the password has changed since.
     * With `secondFactor` the session records that the person has also passed a second factor, now, and counts as
     * verified for ten minutes: the code that just signed them in is a fresh second factor.
     * @param {{label?: string, address?: string | null, passwordHash?: string, secondFactor?: boolean}} [details]
     */
    async create(userId, {label = '', address = null, passwordHash = undefined, secondFactor = false} = {}) {
      const token = newToken();
      const made = await store.within({'envsync.user': userId}, async client => {
        if (passwordHash !== undefined) {
          const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1 AND password_hash = $2 FOR SHARE', [userId, passwordHash]);
          if (rowCount !== 1) return false;
        }
        await client.query(`
          INSERT INTO envsync_sessions(digest, user_id, expires_at, label, address, second_factor_at, verified_until)
          VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5, CASE WHEN $6::boolean THEN now() END,
            CASE WHEN $6::boolean THEN now() + make_interval(secs => $7) END)`,
        [tokenDigest(token), userId, idleSeconds, label.slice(0, 200), address, secondFactor, verifySeconds]);
        return true;
      });
      return made ? token : null;
    },

    /**
     * The live session for a cookie secret, or null when it is unknown, idle too long or past seven days.
     * A found session has its idle time extended, at most once a minute.
     */
    async find(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
      const digest = tokenDigest(token);
      return store.within({'envsync.credential': digest}, async client => {
        const {rows: [row]} = await client.query(`
          SELECT digest, user_id AS "userId", created_at AS "createdAt", authenticated_at AS "authenticatedAt",
            second_factor_at AS "secondFactorAt", verified_until AS "verifiedUntil",
            seen_at < now() - make_interval(secs => $2) AS stale
          FROM envsync_sessions WHERE digest = $1 AND NOT ${sessionExpired}`, [digest, touchSeconds]);
        if (!row) return null;
        if (row.stale) {
          await client.query(`UPDATE envsync_sessions SET seen_at = now(),
            expires_at = least(now() + make_interval(secs => $2), created_at + make_interval(secs => $3))
            WHERE digest = $1`, [digest, idleSeconds, absoluteSeconds]);
        }
        const {stale, ...session} = row;
        return session;
      });
    },

    /** Ends the session a cookie names. Unknown cookies are ignored. */
    async end(token) {
      if (typeof token !== 'string' || !token) return;
      await store.within({'envsync.credential': tokenDigest(token)}, client =>
        client.query('DELETE FROM envsync_sessions WHERE digest = $1', [tokenDigest(token)]));
    },

    /** Records that the person has just proved who they are again, for the recent-sign-in rule. False when the session is gone. */
    async reauthenticate(digest) {
      const {rowCount} = await store.within({'envsync.credential': digest}, client => client.query(
        'UPDATE envsync_sessions SET authenticated_at = now() WHERE digest = $1', [digest]));
      return rowCount === 1;
    },

    /** Records that this session passed a second-factor check, for ten minutes. Other sessions of the person are untouched. False when it is gone. */
    async verify(digest) {
      const {rowCount} = await store.within({'envsync.credential': digest}, client => client.query(
        'UPDATE envsync_sessions SET verified_until = now() + make_interval(secs => $2) WHERE digest = $1 AND NOT ' + sessionExpired, [digest, verifySeconds]));
      return rowCount === 1;
    },

    /** Locks this session again at once ("lock now"): protected actions ask for the second factor again. Other sessions are untouched. False when it is gone. */
    async lock(digest) {
      const {rowCount} = await store.within({'envsync.credential': digest}, client => client.query(
        'UPDATE envsync_sessions SET verified_until = NULL WHERE digest = $1 AND NOT ' + sessionExpired, [digest]));
      return rowCount === 1;
    },

    /** Ends one of a person's sessions by its digest. False when it is not theirs. */
    async endOne(userId, digest) {
      const {rowCount} = await store.within({'envsync.user': userId}, client => client.query(
        'DELETE FROM envsync_sessions WHERE user_id = $1 AND digest = $2', [userId, String(digest)]));
      return rowCount === 1;
    },

    /** Ends every session of a person except the one named by `keep` (a digest), or all of them. */
    async endOthers(userId, keep = null) {
      const {rowCount} = await store.within({'envsync.user': userId}, client => client.query(
        'DELETE FROM envsync_sessions WHERE user_id = $1 AND ($2::text IS NULL OR digest <> $2)', [userId, keep]));
      return rowCount ?? 0;
    },

    /** A person's live sessions, newest first, for the account screen. Digests are returned so one can be ended. */
    async list(userId) {
      const {rows} = await store.within({'envsync.user': userId}, client => client.query(`
        SELECT digest, label, address, created_at AS "createdAt", seen_at AS "seenAt"
        FROM envsync_sessions WHERE user_id = $1 AND NOT ${sessionExpired}
        ORDER BY created_at DESC, digest LIMIT 100`, [userId]));
      return rows;
    },
  };
}
