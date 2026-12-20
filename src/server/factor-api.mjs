import {createRouteRunner} from './api-routes.mjs';
import {bucketKey, rules} from './limits.mjs';
import {FactorsUnavailable} from './factors.mjs';
import {base32Encode, otpauthUri} from './totp.mjs';

const unavailable = 'Authenticator setup is off because this server has no key file';

/**
 * The second-factor routes for the signed-in person: what they have, setting up an authenticator, removing it and
 * renewing recovery codes. Setup and removal need a sign-in within ten minutes. The secret and the recovery codes are
 * in the answers that make them and never again, and neither is logged or counted.
 * @param {{factors: any, people: {account(userId: string): Promise<{email?: string | null, signInEmail?: string | null} | null>}, sessions: any, origin: string, trustedProxies?: any, limits?: any}} options
 */
export function createFactorApi({factors, people, sessions, origin, trustedProxies, limits}) {
  /** Runs a factors call, turning a missing key file into the answer that says so. */
  async function guarded(fail, work) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof FactorsUnavailable)) throw error;
      fail(503, unavailable, 'unavailable');
      return undefined;
    }
  }
  const routes = [
    {method: 'GET', pattern: /^\/v1\/me\/factors$/, body: false, async run({userId, done}) {
      const authenticator = await factors.totp.status(userId);
      done(200, {available: factors.available, authenticator, recovery: await factors.recovery.remaining(userId)});
    }},
    // Verify: prove the second factor again on this session, which unlocks protected actions on it for ten minutes.
    {method: 'POST', pattern: /^\/v1\/me\/verify$/, body: true, async run({userId, session, input, done, fail}) {
      if (!await factors.hasFactor(userId)) return fail(409, 'You have no second factor to check. Set one up first', 'no_factor');
      const authenticator = typeof input.code === 'string';
      if (authenticator === (typeof input.recovery === 'string')) return fail(400, 'Send an authenticator code or a recovery code', 'code');
      // Wrong codes are counted for this session and for the person across sessions, so a stolen cookie cannot guess.
      const buckets = limits ? [[bucketKey('verify-session', session.digest), rules.verifySession], [bucketKey('verify-user', userId), rules.verifyUser]] : [];
      let held = 0;
      for (const [key] of buckets) held = Math.max(held, await limits.check(key));
      if (held) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(held)});
      const good = await guarded(fail, () => authenticator ? factors.totp.verify(userId, input.code) : factors.recovery.spend(userId, input.recovery));
      if (good === undefined) return;
      if (!good) {
        let after = 0;
        for (const [key, rule] of buckets) after = Math.max(after, await limits.fail(key, rule));
        if (after) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(after)});
        return fail(401, 'That code is not valid, or it was already used. Wait for the next code from your app', 'code');
      }
      if (limits) await limits.clear(bucketKey('verify-session', session.digest));
      if (!await sessions.verify(session.digest)) return fail(401, 'Sign in to continue', 'signin');
      done(200, {ok: true, ...(authenticator ? {} : {recovery: await factors.recovery.remaining(userId)})});
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/authenticator$/, body: false, recent: true, spend: 'factorSetup', async run({userId, done, fail}) {
      if (!factors.available) return fail(503, unavailable, 'unavailable');
      const secret = await guarded(fail, () => factors.totp.begin(userId));
      if (secret === undefined) return;
      if (secret === null) return fail(409, 'An authenticator is already set up. Remove it before setting up another', 'factor_exists');
      const account = await people.account(userId);
      done(200, {secret: base32Encode(secret), uri: otpauthUri({secret, account: account?.email ?? account?.signInEmail ?? 'account'})});
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/authenticator\/confirm$/, body: true, recent: true, spend: 'factorCode', async run({userId, input, done, fail}) {
      if (typeof input.code !== 'string') return fail(400, 'Send the code from your authenticator app', 'code');
      const result = await guarded(fail, () => factors.totp.confirm(userId, input.code));
      if (result === undefined) return;
      if (result === 'none') return fail(409, 'No setup is waiting. Start again', 'no_setup');
      if (result === 'wrong') return fail(400, 'That code is not valid. Check the time on your phone and try the next one', 'code');
      done(200, {ok: true, recovery: await factors.recovery.regenerate(userId)});
    }},
    {method: 'DELETE', pattern: /^\/v1\/me\/factors\/authenticator$/, body: false, recent: true, verify: true, async run({userId, done, fail}) {
      if (!await factors.totp.remove(userId)) return fail(404, 'There is no authenticator to remove', 'not_found');
      done(200, {ok: true});
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/recovery$/, body: false, recent: true, verify: true, spend: 'factorSetup', async run({userId, done, fail}) {
      const codes = await factors.recovery.regenerate(userId);
      if (!codes) return fail(409, 'Recovery codes back up a second factor. Set one up first', 'no_factor');
      done(200, {ok: true, recovery: codes});
    }},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
