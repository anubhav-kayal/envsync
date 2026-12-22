import {createHash, randomUUID} from 'node:crypto';
import {addressBucket, clientAddress} from './client-address.mjs';
import {bucketKey, reserve, rules} from './limits.mjs';
import {handRoutedRoutes} from './route-table.mjs';
import {codeDigest, normalizeCode} from './operator.mjs';
import {acceptInvitation, invitationDigest, invitationUsable} from './invitations.mjs';
import {claimOrganizations} from './organizations.mjs';
import {checkPassword, PasswordBusy, PasswordRejected} from './passwords.mjs';
import {FactorsUnavailable} from './factors.mjs';
import {changeProblem, clearedSessionCookie, newToken, readCookie, recentProblem, returnRoute, sessionCookie, sessionCookieName, verifiedProblem} from './sessions.mjs';

/** The address as people type it: trimmed and lower-case. Null when it cannot be an email address. */
export function normalizeEmail(text) {
  if (typeof text !== 'string') return null;
  const email = text.trim().toLowerCase();
  return email.length <= 254 && !/[\u0000-\u001f\u007f]/.test(email) && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) ? email : null;
}

/** The sign-in address is already used by another password account. */
export class AddressTaken extends Error {}
/** The invitation could not be used, so the account was not made. */
export class InvitationInvalid extends Error {}

const pendingName = '__Host-envsync-signin';
const pendingSeconds = 600;
const pendingCookie = (token, seconds = pendingSeconds) =>
  pendingName + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;

// The half-signed-in state of a person whose second step is still to come. It is its own cookie, not a session
// cookie, so nothing that looks for a session can ever see it: the only route that reads it is /auth/second.
const secondName = '__Host-envsync-second';
const secondCookie = (token, seconds = pendingSeconds) =>
  secondName + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;

const identityKey = (issuer, subject) => issuer + '\n' + subject;
/** A short, opaque name for one identity, so the account screen can ask to remove it without the subject. */
const identityId = (issuer, subject) => createHash('sha256').update(identityKey(issuer, subject)).digest('hex').slice(0, 16);
/** A provider's display name, made safe to store: no control characters, at most 100 characters. */
const cleanName = value => typeof value === 'string' ? [...value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 100).join('') : '';

const setUser = (client, id) => client.query("SELECT set_config('envsync.user', $1, true)", [id]);

/**
 * People and passwords in PostgreSQL. Each operation opens exactly the scopes it needs: the sign-in
 * address (to find one person), the code digest (to spend one code) and then that person's own rows.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresPeople(store) {
  /** Replaces or creates the password, and ends the person's sessions except `keep` (a digest). */
  async function savePassword(client, userId, hash, keep = null) {
    // A new password withdraws any recovery code issued before it, so an old code cannot undo the change.
    await client.query("DELETE FROM envsync_challenges WHERE purpose = 'recovery' AND user_id = $1", [userId]);
    // A sign-in that has passed the password and waits for its second step used the old one, so it ends too.
    await client.query("DELETE FROM envsync_challenges WHERE purpose = 'second-step' AND user_id = $1", [userId]);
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

    /** The person an identity belongs to, or null. */
    findIdentity: (issuer, subject) => store.within({'envsync.identity': identityKey(issuer, subject)}, async client => {
      const {rows: [row]} = await client.query('SELECT user_id AS "userId" FROM envsync_identities WHERE issuer = $1 AND subject = $2', [issuer, subject]);
      return row?.userId ?? null;
    }),

    /**
     * Creates a person for an identity the provider has just proved. A verified address that another person
     * already holds, or that is another person's password sign-in address, is a clash: nothing is created and
     * nothing is linked, whatever the address says. `separate` skips the check: that is "continue as a separate
     * account". It keeps the address verified unless another person already holds it verified, which only
     * one person may. Returns {id} or {clash: true}.
     * With an `invitation` (a digest) the person joins its organization in the same transaction, and a failed
     * invitation (throws InvitationInvalid) leaves no account behind: this is for sign-up that needs the invitation.
     * @param {{issuer: string, subject: string, email: string | null, emailVerified: boolean, name: string, separate?: boolean, invitation?: string | null, from?: string | null}} input
     */
    async signUpIdentity({issuer, subject, email, emailVerified, name, separate = false, invitation = null, from = null}) {
      const attempt = async verified => {
        const id = randomUUID();
        return store.within({'envsync.user': id, ...(email ? {'envsync.login': email} : {}), ...(invitation ? {'envsync.credential': invitation} : {})}, async client => {
          if (verified && !separate) {
            const {rowCount} = await client.query('SELECT 1 FROM envsync_users WHERE (email_verified AND email = $1) OR sign_in_email = $1 LIMIT 1', [email]);
            if (rowCount) return {clash: true};
          }
          await client.query('INSERT INTO envsync_users(id, email, email_verified, name) VALUES ($1, $2, $3, $4)', [id, email, verified, name]);
          await client.query('INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ($1, $2, $3)', [issuer, subject, id]);
          if (!invitation) return {id, joined: null};
          const accepted = await acceptInvitation(client, id, invitation, from);
          if (accepted.problem) throw new InvitationInvalid();
          return {id, joined: accepted.organization};
        });
      };
      const verified = emailVerified && email !== null;
      try {
        return await attempt(verified);
      } catch (error) {
        if (error?.code !== '23505') throw error;
        // Two sign-ins racing: the identity may now exist.
        const existing = await this.findIdentity(issuer, subject);
        if (existing) return {id: existing, joined: null};
        if (!separate || !verified) return {clash: true};
        // Another person holds this verified address, so a separate account keeps it only as an unverified label.
        return attempt(false);
      }
    },

    /** The provider subjects a person has linked for one issuer. */
    identitySubjects: (userId, issuer) => store.within({'envsync.user': userId}, async client => {
      const {rows} = await client.query('SELECT subject FROM envsync_identities WHERE user_id = $1 AND issuer = $2', [userId, issuer]);
      return rows.map(row => row.subject);
    }),

    /**
     * Adds an identity to a person: 'linked', 'already' (theirs already) or 'taken' (another person's).
     * With `passwordHash` it is done only while that is still their password hash, otherwise 'changed'.
     */
    linkIdentity: (userId, issuer, subject, passwordHash = undefined) => store.within({'envsync.user': userId, 'envsync.identity': identityKey(issuer, subject)}, async client => {
      if (passwordHash !== undefined) {
        const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1 AND password_hash = $2 FOR SHARE', [userId, passwordHash]);
        if (rowCount !== 1) return 'changed';
      }
      const added = await client.query('INSERT INTO envsync_identities(issuer, subject, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [issuer, subject, userId]);
      if (added.rowCount) return 'linked';
      const {rows: [row]} = await client.query('SELECT user_id AS "userId" FROM envsync_identities WHERE issuer = $1 AND subject = $2', [issuer, subject]);
      return row?.userId === userId ? 'already' : 'taken';
    }),

    /** An unfinished sign-in that needs a choice: what the provider said, kept for ten minutes under a secret. */
    pending: {
      save: (token, data) => store.within(credential('oidc-pending', token), client => client.query(`
        INSERT INTO envsync_challenges(digest, purpose, data, expires_at) VALUES ($1, 'oidc-pending', $2, now() + make_interval(secs => $3))`,
      [codeDigest('oidc-pending', token), data, pendingSeconds])),
      peek: token => store.within(credential('oidc-pending', token), async client => {
        const {rows: [row]} = await client.query("SELECT data FROM envsync_challenges WHERE digest = $1 AND purpose = 'oidc-pending' AND expires_at > now()", [codeDigest('oidc-pending', token)]);
        return row?.data ?? null;
      }),
      spend: token => store.within(credential('oidc-pending', token), async client => (await spend(client, 'oidc-pending', token))?.data ?? null),
    },

    /** What the account screen shows. Identities carry an opaque id, never the provider's subject. */
    account: userId => store.within({'envsync.user': userId}, async client => {
      const {rows: [user]} = await client.query(`SELECT id, email, email_verified AS "emailVerified", sign_in_email AS "signInEmail",
        name, has_factor AS "hasFactor", created_at AS "createdAt" FROM envsync_users WHERE id = $1`, [userId]);
      if (!user) return null;
      const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1', [userId]);
      const {rows} = await client.query('SELECT issuer, subject, created_at AS "createdAt" FROM envsync_identities WHERE user_id = $1 ORDER BY created_at, issuer, subject', [userId]);
      return {...user, hasPassword: rowCount === 1, identities: rows.map(row => ({id: identityId(row.issuer, row.subject), issuer: row.issuer, createdAt: row.createdAt}))};
    }),

    rename: (userId, name) => store.within({'envsync.user': userId}, client => client.query('UPDATE envsync_users SET name = $2 WHERE id = $1', [userId, name])),

    /** The stored password hash, or null when the person signs in only through a provider. */
    passwordHash: userId => store.within({'envsync.user': userId}, async client => {
      const {rows: [row]} = await client.query('SELECT password_hash AS hash FROM envsync_credentials WHERE user_id = $1', [userId]);
      return row?.hash ?? null;
    }),

    /** Removes one identity by its opaque id: 'removed', 'missing', or 'last' when it is the only way left to sign in. */
    unlinkIdentity: (userId, id) => store.within({'envsync.user': userId}, async client => {
      // Locking the user row keeps two removals from each seeing the other identity still there.
      await client.query('SELECT 1 FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
      const {rows} = await client.query('SELECT issuer, subject FROM envsync_identities WHERE user_id = $1', [userId]);
      const target = rows.find(row => identityId(row.issuer, row.subject) === id);
      if (!target) return 'missing';
      const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1', [userId]);
      if (rowCount === 0 && rows.length < 2) return 'last';
      await client.query('DELETE FROM envsync_identities WHERE issuer = $1 AND subject = $2 AND user_id = $3', [target.issuer, target.subject, userId]);
      return 'removed';
    }),

    /** Sets a new password and ends every other session. `keep` is the digest of the session to leave alone. */
    setPassword: (userId, hash, keep = null) => store.within({'envsync.user': userId}, client => savePassword(client, userId, hash, keep)),

    /**
     * Gives a person who only signs in through a provider their first password. The sign-in address is their own
     * verified email. Answers 'added', 'has_password', 'no_email' (nothing to sign in with), 'unverified', or
     * 'unavailable' when the address is already another person's sign-in address; that answer never says whose.
     * `keep` is the digest of the session to leave alone: every other session ends, as with any password change.
     */
    async addPassword(userId, hash, keep = null) {
      try {
        return await store.within({'envsync.user': userId}, async client => {
          const {rows: [user]} = await client.query('SELECT email, email_verified AS "verified" FROM envsync_users WHERE id = $1 FOR UPDATE', [userId]);
          if (!user?.email) return 'no_email';
          if (!user.verified) return 'unverified';
          const {rowCount} = await client.query('SELECT 1 FROM envsync_credentials WHERE user_id = $1', [userId]);
          if (rowCount) return 'has_password';
          await client.query('UPDATE envsync_users SET sign_in_email = $2 WHERE id = $1', [userId, user.email]);
          await savePassword(client, userId, hash, keep);
          return 'added';
        });
      } catch (error) {
        if (error?.code === '23505') return 'unavailable';
        throw error;
      }
    },

    /**
     * Replaces a hash made with older parameters, only while the stored hash is still `old`, so it can never
     * write an old password back over a new one. Unlike a password change it leaves every session alone.
     * True when it replaced the hash.
     */
    upgradeHash: (userId, old, hash) => store.within({'envsync.user': userId}, async client =>
      (await client.query('UPDATE envsync_credentials SET password_hash = $3 WHERE user_id = $1 AND password_hash = $2', [userId, old, hash])).rowCount === 1),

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

    /** Uses an invitation for a signed-in person; see acceptInvitation. */
    acceptInvitation: (userId, digest, from = null) => store.within({'envsync.user': userId, 'envsync.credential': digest}, client => acceptInvitation(client, userId, digest, from)),

    /** Whether an invitation can still be used, without using it; the same answer for every reason it cannot. */
    invitationLive: digest => store.within({'envsync.credential': digest}, client => invitationUsable(client, digest)),

    /**
     * Creates a person with a password. With a setup `code` the code is spent in the same transaction, so a
     * clash on the address leaves it usable and two people racing for one code cannot both succeed.
     * With an `invitation` (a digest) the person joins its organization in the same transaction, and a failed
     * invitation (throws InvitationInvalid) leaves nothing behind.
     * Returns the new id, the organizations the code names and those now claimed, or null when the code is not live.
     * @param {{email: string, name: string, hash: string, code?: string | null, invitation?: string | null, from?: string | null}} input
     */
    async register({email, name, hash, code = null, invitation = null, from = null}) {
      const plain = code === null ? null : normalizeCode(code);
      if (code !== null && !plain) return null;
      const id = randomUUID();
      const scope = {'envsync.user': id, ...(plain ? credential('setup', plain) : {}), ...(invitation ? {'envsync.credential': invitation} : {})};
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
        // The organizations the operator named on the code become this person's, in the same transaction.
        const claimed = await claimOrganizations(client, id, name, organizations);
        let joined = null;
        if (invitation) {
          const accepted = await acceptInvitation(client, id, invitation, from);
          if (accepted.problem) throw new InvitationInvalid();
          joined = accepted.organization;
        }
        return {id, organizations, claimed, joined};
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

/**
 * For the OIDC module: the provider subjects linked by the person behind a request's live database
 * session, or none. Nothing is remembered, so project access ends with the session or the identity.
 */
export const liveSubjects = (sessions, people, issuer) => async request => {
  const session = await sessions.find(readCookie(request, sessionCookieName));
  return session ? people.identitySubjects(session.userId, issuer) : [];
};

const clip = (value, size) => String(value ?? '').slice(0, size);

/**
 * The password routes of accounts mode: sign in, sign out, register and recover. Every change checks the
 * origin first. Failures are counted before anything is revealed, and a wrong password and an unknown
 * address answer identically, after the same amount of hashing work.
 * @param {{people: ReturnType<typeof postgresPeople>, sessions: {create(userId: string, details?: object): Promise<string>, end(token: string | undefined): Promise<void>,
 *     find(token: string | undefined): Promise<{userId: string, digest: string, authenticatedAt: Date | string} | null>,
 *     list(userId: string): Promise<object[]>, endOthers(userId: string, keep?: string | null): Promise<number>, endOne(userId: string, digest: string): Promise<boolean>, reauthenticate(digest: string): Promise<boolean>},
 *   hasher: ReturnType<typeof import('./passwords.mjs').createPasswordHasher>,
 *   factors?: ReturnType<typeof import('./factors.mjs').postgresFactors>,
 *   limits: {check(key: string): Promise<number>, fail(key: string, rule: object): Promise<number>, clear(key: string): Promise<void>, forgive(key: string): Promise<void>},
 *   origin: string, trustedProxies: {trusts(address: string): boolean} | undefined, signup: 'invite' | 'open', landing?: boolean,
 *   pause?: (seconds: number) => Promise<void>, onSignOut?: (request: object) => void, listed?: (subject: string) => boolean,
 *   oidc?: {startLink(userId: string): {location: string, cookie: string},
 *     startSignIn(options: {returnTo?: string | null, invitation?: string | null}): {location: string, cookie: string}}}} options
 */
export function createAccounts({people, sessions, factors = undefined, hasher, limits, origin, trustedProxies, signup, landing = true, onSignOut, listed = () => false, oidc = undefined, pause = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000))}) {
  /** Whether this person must pass a second step before a session is made. */
  const needsSecond = async userId => factors !== undefined && await factors.hasFactor(userId);
  /** What this person can answer the second step with: an authenticator app, a passkey, or a recovery code. */
  const secondMethods = async userId => factors.methods ? factors.methods(userId) : ['authenticator', 'recovery'];

  /**
   * Starts a session and answers with its cookie, returning true. Any session this browser already had ends first.
   * A person with a second factor gets only the half-signed-in cookie, and the answer says a second step is needed.
   */
  async function startSession(request, response, userId, status, body, reply, more = [], passwordHash = undefined) {
    if (await needsSecond(userId)) {
      const secret = await factors.secondStep.start(userId, {after: body, passwordHash});
      if (!secret) return false;
      reply(response, 200, {second_step: true, methods: await secondMethods(userId)}, 'application/json', {'set-cookie': [secondCookie(secret), ...more]});
      return true;
    }
    await sessions.end(readCookie(request, sessionCookieName));
    const token = await sessions.create(userId, {label: clip(request.headers['user-agent'], 200), address: clientAddress(request, trustedProxies), passwordHash});
    // False when the password changed after it was checked: nothing was started and the caller must refuse.
    if (!token) return false;
    reply(response, status, body, 'application/json', {'set-cookie': [sessionCookie(token), ...more]});
    return true;
  }

  /** Starts a session for the browser that made the request and says where to send it: the page it asked for, if any. */
  async function begin(request, userId, returnTo = undefined, query = '', waiting = {}) {
    if (await needsSecond(userId)) {
      const secret = await factors.secondStep.start(userId, {after: {returnTo: returnRoute(returnTo), query, ...waiting}});
      return {location: '/?second-step=1' + (returnRoute(returnTo) ?? ''), cookies: [secondCookie(secret)]};
    }
    await sessions.end(readCookie(request, sessionCookieName));
    const token = await sessions.create(userId, {label: clip(request.headers['user-agent'], 200), address: clientAddress(request, trustedProxies)});
    return {location: '/' + query + (returnRoute(returnTo) ?? ''), token, cookies: [sessionCookie(token)]};
  }

  /** The caller's address for the record, only when trusted proxies say it can be believed. */
  const seenFrom = request => trustedProxies ? clientAddress(request, trustedProxies) : null;

  /** Signs a person in after a provider sign-in, using the invitation the flow carried: where they are sent says how it went. */
  async function beginWithInvitation(request, userId, {returnTo, invitation}) {
    if (!invitation) return begin(request, userId, returnTo);
    // A person with a second factor joins only once the second step has passed: until then the invitation waits with the sign-in.
    if (await needsSecond(userId)) return begin(request, userId, returnTo, '', {invitation});
    const used = await people.acceptInvitation(userId, invitation, seenFrom(request));
    return begin(request, userId, returnTo, used.problem ? '?invitation=invalid' : '?joined=' + encodeURIComponent(used.organization.address));
  }

  /**
   * Runs a password check under limit buckets: refuses while one is blocked, counts a failure in each when
   * the check fails and clears only `pair` when it passes. Answers 'ok', 'wrong', 'busy' or {wait}.
   * `slowed` is the per-account bucket. It is never checked before the password and never refuses anyone:
   * a wrong guess that it counts waits a short, capped time before its answer, and the right password does not wait.
   */
  async function guarded(buckets, pair, test, slowed) {
    let seconds = 0;
    for (const [key] of buckets) seconds = Math.max(seconds, await limits.check(key));
    if (seconds) return {wait: seconds};
    let good = false;
    try {
      good = await test();
    } catch (error) {
      if (error instanceof PasswordBusy) return 'busy';
      throw error;
    }
    if (!good) {
      let after = 0;
      for (const [key, rule] of buckets) after = Math.max(after, await limits.fail(key, rule));
      const slow = slowed ? Math.min(await limits.fail(slowed, rules.account), rules.account.block) : 0;
      if (after) return {wait: after};
      if (slow) await pause(slow);
      return 'wrong';
    }
    // A success clears only this pair, so it cannot be used to wipe the counts of other attempts.
    await limits.clear(pair);
    return 'ok';
  }

  /** Checks the signed-in person's current password. Wrong guesses are counted for them, from this place and from anywhere. */
  function currentPassword(userId, place, hash, text) {
    const pair = bucketKey('password-change-pair', userId, place);
    return guarded([[pair, rules.password]], pair,
      async () => Buffer.byteLength(text) <= 256 && await hasher.verify(text, hash), bucketKey('password-change-user', userId));
  }
  const ownName = value => {
    const name = typeof value === 'string' ? value.trim() : '';
    return [...name].length <= 100 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
  };
  // The routes of the signed-in person's own account come from the route table that docs/openapi.yaml is held to, so a
  // path the table lacks is never answered here. `{id}` in the table is `:id` below.
  const meRoutes = new Set(handRoutedRoutes.filter(route => /^\S+ \/v1\/me(\/|$)/.test(route) && !route.endsWith('/projects')).map(route => route.replace('{id}', ':id')));
  const mePaths = new Set([...meRoutes].map(route => route.split(' ')[1]));
  const formPaths = new Set(handRoutedRoutes.filter(route => route.startsWith('POST /auth/')).map(route => route.split(' ')[1]));
  // Changes that need a recent sign-in: a stolen cookie must not be enough to take the account over.
  const needsRecent = new Set(['PUT /v1/me/password', 'POST /v1/me/password', 'POST /v1/me/identities/link', 'DELETE /v1/me/identities/:id']);

  /**
   * The signed-in person's own account: name, password, sessions and sign-in identities. Everything here
   * needs a live session cookie, and every change needs the exact origin first. Returns false for any
   * path that is not one of these (`/v1/me/projects` is not).
   */
  async function api({request, response, url, parseBody, reply, problem}) {
    const path = url.pathname;
    const key = path.startsWith('/v1/me/sessions/') ? '/v1/me/sessions/:id'
      : path.startsWith('/v1/me/identities/') && path !== '/v1/me/identities/link' ? '/v1/me/identities/:id' : path;
    if (!mePaths.has(key)) return false;
    const refuse = (status, title, code, headers = {}) => problem(response, status, title, headers, code);
    const route = request.method + ' ' + key;
    if (!meRoutes.has(route)) return refuse(405, 'Method not allowed', 'method'), true;
    const writes = request.method !== 'GET';
    const bodied = ['PATCH', 'PUT'].includes(request.method) || ['POST /v1/me/reauth', 'POST /v1/me/password'].includes(route);
    const refusal = writes ? changeProblem(request, origin, {json: bodied}) : null;
    if (refusal) return refuse(refusal.status, refusal.title, refusal.code), true;
    const token = readCookie(request, sessionCookieName);
    const session = await sessions.find(token);
    if (!session) return refuse(401, 'Sign in to continue', 'signin'), true;
    const userId = session.userId;
    const stale = needsRecent.has(route) ? recentProblem(session) : null;
    if (stale) return refuse(stale.status, stale.title, stale.code), true;
    let input = null;
    if (bodied) {
      try {
        input = await parseBody(request);
      } catch {
        input = null;
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return refuse(400, 'Send a JSON object', 'body'), true;
    }
    const place = addressBucket(clientAddress(request, trustedProxies));

    if (route === 'GET /v1/me') {
      const account = await people.account(userId);
      if (!account) return refuse(401, 'Sign in to continue', 'signin'), true;
      reply(response, 200, account);
    } else if (route === 'PATCH /v1/me') {
      const name = ownName(input.name);
      if (name === null) return refuse(400, 'Use a name of at most 100 characters', 'name'), true;
      await people.rename(userId, name);
      reply(response, 200, await people.account(userId));
    } else if (route === 'PUT /v1/me/password') {
      const current = typeof input.current === 'string' ? input.current : '';
      const next = typeof input.password === 'string' ? input.password : '';
      const hash = await people.passwordHash(userId);
      if (!hash) return refuse(409, 'This account has no password', 'no_password'), true;
      try {
        checkPassword(next);
      } catch (error) {
        if (!(error instanceof PasswordRejected)) throw error;
        return refuse(400, error.message, 'password'), true;
      }
      const outcome = await currentPassword(userId, place, hash, current);
      if (outcome === 'busy') return refuse(429, 'Too many sign-ins are being checked. Try again shortly.', 'busy', {'retry-after': '2'}), true;
      if (outcome === 'wrong') return refuse(403, 'The current password is incorrect', 'current_password'), true;
      if (outcome !== 'ok') return refuse(429, 'Too many attempts', 'limited', {'retry-after': String(outcome.wait)}), true;
      let fresh;
      try {
        fresh = await hasher.hash(next);
      } catch (error) {
        if (!(error instanceof PasswordBusy)) throw error;
        return refuse(429, 'Too many sign-ins are being checked. Try again shortly.', 'busy', {'retry-after': '2'}), true;
      }
      // Every other session ends, so a stolen cookie stops working; this one carries on.
      reply(response, 200, {ok: true, ended: await people.setPassword(userId, fresh, session.digest)});
    } else if (route === 'POST /v1/me/password') {
      // A first password, for a person who so far signs in only through a provider.
      const next = typeof input.password === 'string' ? input.password : '';
      // Cheap refusals come first, so an account that has a password never pays for a hash.
      if (await people.passwordHash(userId)) return refuse(409, 'This account already has a password. Change it instead.', 'has_password'), true;
      try {
        checkPassword(next);
      } catch (error) {
        if (!(error instanceof PasswordRejected)) throw error;
        return refuse(400, error.message, 'password'), true;
      }
      // Each hash is counted, whether or not it succeeds, so a stolen session cannot make the server hash without end.
      const tries = bucketKey('first-password-user', userId);
      const held = await limits.check(tries) || await limits.fail(tries, rules.firstPassword);
      if (held) return refuse(429, 'Too many attempts', 'limited', {'retry-after': String(held)}), true;
      let fresh;
      try {
        fresh = await hasher.hash(next);
      } catch (error) {
        if (!(error instanceof PasswordBusy)) throw error;
        return refuse(429, 'Too many sign-ins are being checked. Try again shortly.', 'busy', {'retry-after': '2'}), true;
      }
      const result = await people.addPassword(userId, fresh, session.digest);
      if (result === 'has_password') return refuse(409, 'This account already has a password. Change it instead.', 'has_password'), true;
      if (result === 'no_email') return refuse(409, 'This account has no email address to sign in with', 'no_verified_email'), true;
      if (result === 'unverified') return refuse(409, 'Your provider has not verified your email address, so it cannot be your sign-in address', 'no_verified_email'), true;
      if (result === 'unavailable') return refuse(409, 'This address cannot be used for password sign-in', 'address_unavailable'), true;
      reply(response, 200, {ok: true, signInEmail: (await people.account(userId))?.signInEmail ?? null});
    } else if (route === 'POST /v1/me/reauth') {
      // Re-entering the password is the same proof as signing in again, without ending the session.
      const hash = await people.passwordHash(userId);
      if (!hash) return refuse(409, 'This account has no password. Sign in again with your provider.', 'no_password'), true;
      const outcome = await currentPassword(userId, place, hash, typeof input.password === 'string' ? input.password : '');
      if (outcome === 'busy') return refuse(429, 'Too many sign-ins are being checked. Try again shortly.', 'busy', {'retry-after': '2'}), true;
      if (outcome === 'wrong') return refuse(403, 'The password is incorrect', 'current_password'), true;
      if (outcome !== 'ok') return refuse(429, 'Too many attempts', 'limited', {'retry-after': String(outcome.wait)}), true;
      if (!await sessions.reauthenticate(session.digest)) return refuse(401, 'Sign in to continue', 'signin'), true;
      reply(response, 200, {ok: true});
    } else if (route === 'GET /v1/me/sessions') {
      const items = (await sessions.list(userId)).map(({digest, ...rest}) => ({id: digest, current: digest === session.digest, ...rest}));
      reply(response, 200, {items});
    } else if (route === 'DELETE /v1/me/sessions') {
      reply(response, 200, {ended: await sessions.endOthers(userId, session.digest)});
    } else if (route === 'DELETE /v1/me/sessions/:id') {
      const id = path.slice('/v1/me/sessions/'.length);
      if (!await sessions.endOne(userId, id)) return refuse(404, 'Session not found', 'not_found'), true;
      const ownEnd = id === session.digest;
      if (ownEnd) onSignOut?.(request);
      reply(response, 200, {ok: true}, 'application/json', ownEnd ? {'set-cookie': clearedSessionCookie()} : {});
    } else if (route === 'POST /v1/me/identities/link') {
      if (!oidc) return refuse(404, 'Provider sign-in is not set up', 'no_oidc'), true;
      const started = oidc.startLink(userId);
      reply(response, 200, {url: started.location}, 'application/json', {'set-cookie': started.cookie});
    } else {
      const result = await people.unlinkIdentity(userId, path.slice('/v1/me/identities/'.length));
      if (result === 'missing') return refuse(404, 'Identity not found', 'not_found'), true;
      if (result === 'last') return refuse(409, 'Add a password or another sign-in before removing this one', 'last_sign_in_method'), true;
      reply(response, 200, {ok: true});
    }
    return true;
  }

  return {
    signup,
    /** Whether a signed-out visitor first sees the product page, or goes straight to the sign-in. */
    landing,
    /** The origin every cookie-authenticated change must come from. */
    origin,
    /**
     * What this session still owes before it may read stored values: null when nothing, or the answer to give. Everyone
     * reading values must have a second factor and have passed it (Verify) on this session within ten minutes.
     * An access key is not a session and never comes here.
     */
    async valuesProblem(request) {
      const session = await sessions.find(readCookie(request, sessionCookieName));
      if (!session) return {status: 401, code: 'signin', title: 'Sign in to continue'};
      if (!factors || !await factors.hasFactor(session.userId)) {
        return {status: 403, code: 'factor_required', title: 'Set up a second factor to read stored values'};
      }
      return verifiedProblem(/** @type {{verifiedUntil?: Date | string | null}} */ (session));
    },
    /** The signed-in person's id for a request's session cookie, or null. */
    async userOf(request) {
      const session = await sessions.find(readCookie(request, sessionCookieName));
      return session ? session.userId : null;
    },

    /**
     * What a verified provider sign-in means. A known identity signs in. An unknown one makes an account
     * when sign-up is open or the operator listed the subject in oidc.json, and otherwise is refused.
     * Matching email alone never links: when the address is already held, the person is asked to choose,
     * and anything they choose is proved (a password) or separate. With `link`, the identity is added to
     * the account that started the flow and nothing else changes.
     * @param {{issuer: string, subject: string, email?: unknown, emailVerified: boolean, name?: unknown}} claims
     * @param {{headers: Record<string, string | string[] | undefined>}} request
     * `returnTo` is the dashboard page to come back to, kept with the flow and with a choice that is waiting.
     * With an `invitation` digest, an unknown identity may make an account whatever sign-up says, and whoever signs
     * in joins its organization; the address says how that went (`?joined=` and the organization, or `?invitation=invalid`).
     * @param {{link?: string, returnTo?: string, invitation?: string}} [flow]
     */
    async oidcSignIn(claims, request, {link, returnTo, invitation} = {}) {
      const {issuer, subject} = claims;
      if (link) {
        const session = await sessions.find(readCookie(request, sessionCookieName));
        if (!session || session.userId !== link) return {location: '/?link=failed'};
        const result = await people.linkIdentity(link, issuer, subject);
        return {location: '/?link=' + (result === 'taken' ? 'taken' : 'done')};
      }
      const existing = await people.findIdentity(issuer, subject);
      if (existing) return beginWithInvitation(request, existing, {returnTo, invitation});
      const gated = signup !== 'open' && !listed(subject);
      if (gated && !(invitation && await people.invitationLive(invitation))) return {location: '/?sign-in=invite_only'};
      const email = normalizeEmail(claims.email);
      const person = {issuer, subject, email, emailVerified: claims.emailVerified === true && email !== null, name: cleanName(claims.name)};
      // When the invitation is what lets this person in, the account and the membership are made together or not at all.
      let made;
      try {
        made = await people.signUpIdentity(gated ? {...person, invitation, from: seenFrom(request)} : person);
      } catch (error) {
        if (error instanceof InvitationInvalid) return {location: '/?sign-in=invite_only'};
        throw error;
      }
      if (made.joined) return begin(request, made.id, returnTo, '?joined=' + encodeURIComponent(made.joined.address));
      if (made.id) return beginWithInvitation(request, made.id, {returnTo, invitation});
      const secret = newToken();
      await people.pending.save(secret, {...person, ...invitation ? {invitation} : {}, ...returnRoute(returnTo) ? {returnTo} : {}});
      return {location: '/?sign-in=choose', cookies: [pendingCookie(secret)]};
    },

    /** Answers the account routes and returns true; returns false for any other request. */
    async route({request, response, url, parseBody, reply, problem}) {
      const path = url.pathname;
      if (path.startsWith('/v1/me') && await api({request, response, url, parseBody, reply, problem})) return true;
      if (request.method === 'GET' && path === '/v1/auth/second') {
        // What the waiting sign-in can be answered with, so the screen offers only that. Nothing about the person.
        const secret = readCookie(request, secondName);
        const waiting = secret && factors ? await factors.secondStep.peek(secret) : null;
        if (!waiting) return problem(response, 401, 'This sign-in has expired. Sign in again.', {'set-cookie': secondCookie('', 0)}, 'expired'), true;
        reply(response, 200, {methods: await secondMethods(waiting.userId)});
        return true;
      }
      if (request.method === 'GET' && path === '/v1/auth/oidc/pending') {
        const secret = readCookie(request, pendingName);
        const waiting = secret ? await people.pending.peek(secret) : null;
        if (!waiting) return problem(response, 404, 'No sign-in is waiting', {}, 'expired'), true;
        // Only what the person needs to decide: the address and name the provider gave, never the subject.
        reply(response, 200, {email: waiting.email, name: waiting.name, verified: waiting.emailVerified});
        return true;
      }
      if (request.method !== 'POST' || !formPaths.has(path)) return false;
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
        response.writeHead(303, {location: '/', 'set-cookie': [clearedSessionCookie(), secondCookie('', 0)], 'cache-control': 'no-store'});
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

      /** The password was changed after it was checked, so nothing is started or linked. */
      const changed = () => refuse(401, 'Email or password is incorrect', 'credentials');
      /** Sends the answer for anything but 'ok'; returns true when it did. */
      function answered(outcome) {
        if (outcome === 'ok') return false;
        if (outcome === 'busy') busy();
        else if (outcome === 'wrong') refuse(401, 'Email or password is incorrect', 'credentials');
        else wait(outcome.wait);
        return true;
      }
      /** The sign-in limit buckets for a typed address from this place. */
      function signInBuckets(typed) {
        const keyed = String(typed ?? '').trim().toLowerCase().slice(0, 254);
        const pair = bucketKey('signin-pair', keyed, place);
        /** @type {[string, {max: number, window: number, block: number}][]} */
        const buckets = [[pair, rules.password], [bucketKey('signin-address', place), rules.address]];
        return {pair, buckets, slowed: bucketKey('signin-account', keyed)};
      }
      /** Checks an address and password together, doing the same work for an unknown address. */
      async function checkLogin(typed, text) {
        const {pair, buckets, slowed} = signInBuckets(typed);
        const typedEmail = normalizeEmail(typed);
        let person = null;
        const outcome = await guarded(buckets, pair, async () => {
          person = typedEmail && Buffer.byteLength(text) <= 256 ? await people.findByAddress(typedEmail) : null;
          return Buffer.byteLength(text) <= 256 && await hasher.verify(text, person?.hash) && Boolean(person);
        }, slowed);
        return {outcome, person};
      }

      if (path === '/auth/password') {
        const {outcome, person} = await checkLogin(input.email, password);
        if (answered(outcome) || !person) return true;
        let current = person.hash;
        if (hasher.needsRehash(person.hash)) {
          try {
            const upgraded = await hasher.hash(password);
            if (await people.upgradeHash(person.id, person.hash, upgraded)) current = upgraded;
          } catch {
            // Keeping the old hash is safe; it is upgraded at the next sign-in.
          }
        }
        if (!await startSession(request, response, person.id, 200, {ok: true}, reply, [], current)) changed();
        return true;
      }

      if (path === '/auth/second/passkey') {
        // The one-time challenge a passkey signs for this waiting sign-in. It counts against the same limits as a code.
        if (!factors?.passkeys) return refuse(404, 'Passkeys are not set up', 'no_second_step'), true;
        const secret = readCookie(request, secondName);
        const waiting = secret ? await factors.secondStep.peek(secret) : null;
        if (!secret || !waiting) return refuse(401, 'This sign-in has expired. Sign in again.', 'expired', {'set-cookie': secondCookie('', 0)}), true;
        let held = 0;
        for (const key of [bucketKey('second-token', secret), bucketKey('second-user', waiting.userId), bucketKey('second-address', place)]) held = Math.max(held, await limits.check(key));
        if (held) return wait(held), true;
        const options = await factors.passkeys.beginAssertion(waiting.userId, 'second:' + secret);
        if (!options) return refuse(404, 'You have no passkey to use', 'no_passkey'), true;
        reply(response, 200, options);
        return true;
      }

      if (path === '/auth/second') {
        if (!factors) return refuse(404, 'Second steps are not set up', 'no_second_step'), true;
        const secret = readCookie(request, secondName);
        const waiting = secret ? await factors.secondStep.peek(secret) : null;
        const gone = {'set-cookie': secondCookie('', 0)};
        if (!secret || !waiting) return refuse(401, 'This sign-in has expired. Sign in again.', 'expired', gone), true;
        const {userId} = waiting;
        const tokenKey = bucketKey('second-token', secret);
        /** @type {[string, {max: number, window: number, block: number}][]} */
        const buckets = [[tokenKey, rules.secondStep], [bucketKey('second-user', userId), rules.secondStepUser], [bucketKey('second-address', place), rules.address]];
        let held = 0;
        for (const [key] of buckets) held = Math.max(held, await limits.check(key));
        if (held) return wait(held), true;
        const sent = ['code', 'recovery', 'passkey'].filter(name => input[name] !== undefined);
        const malformed = sent.length !== 1 || (sent[0] === 'passkey' ? !factors.passkeys || !input.passkey || typeof input.passkey !== 'object' : typeof input[sent[0]] !== 'string');
        if (malformed) return refuse(400, 'Send an authenticator code, a passkey or a recovery code', 'code'), true;
        const authenticator = sent[0] === 'code';
        // The attempt is counted before the code is looked at, so a burst of parallel guesses cannot all be checked.
        const counted = await reserve(limits, buckets);
        const forgive = () => Promise.all(buckets.map(([key]) => limits.forgive(key)));
        // Five attempts end this waiting sign-in: the password has to be entered again.
        if (counted[0]) {
          await factors.secondStep.spend(secret);
          return refuse(401, 'Too many wrong codes. Sign in again.', 'expired', gone), true;
        }
        const after = Math.max(...counted);
        if (after) return wait(after), true;
        let good;
        try {
          good = authenticator ? await factors.totp.verify(userId, input.code)
            : sent[0] === 'passkey' ? await factors.passkeys.assert(userId, 'second:' + secret, input.passkey)
              : await factors.recovery.spend(userId, input.recovery);
        } catch (error) {
          await forgive();
          if (!(error instanceof FactorsUnavailable)) throw error;
          return refuse(503, 'Authenticator codes cannot be checked without the key file', 'unavailable'), true;
        }
        if (!good) return refuse(401, 'That code is not valid', 'code'), true;
        // A right code costs nothing: only wrong ones stay counted.
        await forgive();
        // Whoever spends the waiting sign-in first gets the session; a parallel request finds it gone.
        const done = await factors.secondStep.spend(secret);
        if (!done || done.userId !== userId) return refuse(401, 'This sign-in has expired. Sign in again.', 'expired', gone), true;
        await limits.clear(tokenKey);
        await sessions.end(readCookie(request, sessionCookieName));
        const token = await sessions.create(userId, {label: clip(request.headers['user-agent'], 200), address: clientAddress(request, trustedProxies), secondFactor: true});
        const {query: plain = '', invitation, ...rest} = done.after;
        let query = plain;
        // An invitation that came with a provider sign-in is used now that the second step has passed.
        if (typeof invitation === 'string') {
          const used = await people.acceptInvitation(userId, invitation, seenFrom(request));
          query = used.problem ? '?invitation=invalid' : '?joined=' + encodeURIComponent(used.organization.address);
        }
        const body = {...rest, ok: true, ...(query ? {query} : {}), ...(sent[0] === 'recovery' ? {recovery: await factors.recovery.remaining(userId)} : {})};
        reply(response, 200, body, 'application/json', {'set-cookie': [sessionCookie(token), secondCookie('', 0)]});
        return true;
      }

      if (path === '/auth/oidc/start') {
        // A provider sign-in that carries an invitation and a page to come back to, kept on the server with the flow.
        if (!oidc) return refuse(404, 'Provider sign-in is not set up', 'no_oidc'), true;
        let digest = null;
        if (input.invitation !== undefined && input.invitation !== null && input.invitation !== '') {
          const tries = bucketKey('code-address', place);
          const held = await limits.check(tries);
          if (held) return wait(held), true;
          digest = invitationDigest(input.invitation);
          if (!(digest && await people.invitationLive(digest))) {
            const after = await limits.fail(tries, rules.address);
            return (after ? wait(after) : refuse(404, 'That invitation is not valid', 'invitation')), true;
          }
        }
        const started = oidc.startSignIn({returnTo: returnRoute(input.returnTo), invitation: digest});
        reply(response, 200, {url: started.location}, 'application/json', {'set-cookie': started.cookie});
        return true;
      }

      if (path === '/auth/oidc/continue' || path === '/auth/oidc/link') {
        const secret = readCookie(request, pendingName);
        const waiting = secret ? await people.pending.peek(secret) : null;
        if (!waiting) {
          refuse(410, 'This sign-in has expired. Sign in again.', 'expired');
          return true;
        }
        let userId;
        let linkedHash;
        if (path === '/auth/oidc/link') {
          // Linking needs the password of the account it joins, checked under the same limits as signing in.
          const {outcome, person} = await checkLogin(input.email, password);
          if (answered(outcome) || !person) return true;
          userId = person.id;
          linkedHash = person.hash;
        }
        const chosen = await people.pending.spend(secret);
        if (!chosen) {
          refuse(410, 'This sign-in has expired. Sign in again.', 'expired');
          return true;
        }
        let made;
        if (!userId) {
          try {
            made = await people.signUpIdentity({...chosen, separate: true, invitation: signup !== 'open' && !listed(chosen.subject) ? chosen.invitation ?? null : null, from: seenFrom(request)});
          } catch (error) {
            if (!(error instanceof InvitationInvalid)) throw error;
            refuse(403, 'Sign-up needs a valid invitation', 'invite_only');
            return true;
          }
          if (!made.id) {
            refuse(409, 'That identity is already in use', 'identity_taken');
            return true;
          }
          userId = made.id;
        } else {
          const linked = await people.linkIdentity(userId, chosen.issuer, chosen.subject, linkedHash);
          if (linked === 'changed') {
            changed();
            return true;
          }
          if (linked === 'taken') {
            refuse(409, 'That identity belongs to another account', 'identity_taken');
            return true;
          }
        }
        /** @type {Record<string, unknown>} */
        const body = returnRoute(chosen.returnTo) ? {ok: true, returnTo: chosen.returnTo} : {ok: true};
        if (made?.joined) body.organization = made.joined;
        else if (chosen.invitation) {
          const used = await people.acceptInvitation(userId, chosen.invitation, seenFrom(request));
          if (used.problem) body.invitation = 'invalid';
          else body.organization = used.organization;
        }
        if (!await startSession(request, response, userId, path === '/auth/oidc/link' ? 200 : 201, body, reply, [pendingCookie('', 0)], linkedHash)) changed();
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

      // Registration: a setup code, an invitation, or open sign-up when the operator has chosen it.
      const withCode = input.code !== undefined && input.code !== null && input.code !== '';
      const invited = input.invitation !== undefined && input.invitation !== null && input.invitation !== '';
      if (withCode && invited) {
        refuse(400, 'Use a setup code or an invitation, not both', 'code');
        return true;
      }
      if (!withCode && !invited && signup !== 'open') {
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
      const digest = invited ? invitationDigest(input.invitation) : null;
      if (invited && !(digest && await people.invitationLive(digest))) {
        await refused(401, 'That invitation is not valid', 'invitation');
        return true;
      }
      let created;
      try {
        created = await people.register({email, name, hash: await hasher.hash(password), code: withCode ? input.code : null, invitation: digest,
          from: trustedProxies ? clientAddress(request, trustedProxies) : null});
      } catch (error) {
        if (error instanceof InvitationInvalid) {
          await refused(401, 'That invitation is not valid', 'invitation');
          return true;
        }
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
      await startSession(request, response, created.id, 201, created.joined ? {ok: true, organization: created.joined} : {ok: true}, reply);
      return true;
    },
  };
}
