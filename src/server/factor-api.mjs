import {createRouteRunner} from './api-routes.mjs';
import {bucketKey, reserve, rules} from './limits.mjs';
import {FactorRequired, FactorsUnavailable} from './factors.mjs';
import {base32Encode, otpauthUri} from './totp.mjs';

const unavailable = 'Authenticator setup is off because this server has no key file';

/**
 * The second-factor routes for the signed-in person: what they have, setting up an authenticator, removing it and
 * renewing recovery codes. Setup and removal need a sign-in within ten minutes. The secret and the recovery codes are
 * in the answers that make them and never again, and neither is logged or counted.
 * @param {{factors: any, people: {account(userId: string): Promise<{email?: string | null, signInEmail?: string | null, name?: string | null} | null>}, sessions: any, origin: string, trustedProxies?: any, limits?: any}} options
 */
export function createFactorApi({factors, people, sessions, origin, trustedProxies, limits}) {
  /** Runs a factors call, turning a missing key file into the answer that says so. */
  async function guarded(fail, work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FactorRequired) {
        fail(409, 'You belong to ' + error.organizations.join(', ') + ', which requires a second factor. Add another one before you remove this one, or leave first', 'factor_required');
        return undefined;
      }
      if (!(error instanceof FactorsUnavailable)) throw error;
      fail(503, unavailable, 'unavailable');
      return undefined;
    }
  }
  const routes = [
    {method: 'GET', pattern: /^\/v1\/me\/factors$/, body: false, async run({userId, done}) {
      const authenticator = await factors.totp.status(userId);
      const passkeys = factors.passkeys ? {passkeys: await factors.passkeys.list(userId), passkeyLimit: factors.passkeys.limit} : {};
      done(200, {available: factors.available, authenticator, recovery: await factors.recovery.remaining(userId), ...passkeys});
    }},
    // Verify: prove the second factor again on this session, which unlocks protected actions on it for ten minutes.
    {method: 'POST', pattern: /^\/v1\/me\/verify$/, body: true, async run({userId, session, input, done, fail}) {
      if (!await factors.hasFactor(userId)) return fail(409, 'You have no second factor to check. Set one up first', 'no_factor');
      const sent = ['code', 'recovery', 'passkey'].filter(name => input[name] !== undefined);
      const malformed = sent.length !== 1 || (sent[0] === 'passkey' ? !factors.passkeys || !input.passkey || typeof input.passkey !== 'object' : typeof input[sent[0]] !== 'string');
      if (malformed) return fail(400, 'Send an authenticator code, a passkey or a recovery code', 'code');
      // Wrong codes are counted for this session and for the person across sessions, so a stolen cookie cannot guess.
      /** @type {[string, {max: number, window: number, block: number}][]} */
      const buckets = limits ? [[bucketKey('verify-session', session.digest), rules.verifySession], [bucketKey('verify-user', userId), rules.verifyUser]] : [];
      let held = 0;
      for (const [key] of buckets) held = Math.max(held, await limits.check(key));
      if (held) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(held)});
      // The attempt is counted before the code is looked at, so a burst of parallel guesses cannot all be checked.
      const after = limits ? Math.max(0, ...await reserve(limits, buckets)) : 0;
      if (after) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(after)});
      const forgive = () => limits ? Promise.all(buckets.map(([key]) => limits.forgive(key))) : undefined;
      const good = await guarded(fail, () => sent[0] === 'code' ? factors.totp.verify(userId, input.code)
        : sent[0] === 'passkey' ? factors.passkeys.assert(userId, 'verify:' + session.digest, input.passkey) : factors.recovery.spend(userId, input.recovery));
      if (good === undefined) return forgive();
      if (!good) return fail(401, 'That code is not valid, or it was already used. Wait for the next code from your app', 'code');
      await forgive();
      if (limits) await limits.clear(bucketKey('verify-session', session.digest));
      if (!await sessions.verify(session.digest)) return fail(401, 'Sign in to continue', 'signin');
      done(200, {ok: true, ...(sent[0] === 'recovery' ? {recovery: await factors.recovery.remaining(userId)} : {})});
    }},
    // Lock now: this session must pass the second factor again for anything protected, whatever time was left. Needs no factor, so it can never be refused.
    {method: 'DELETE', pattern: /^\/v1\/me\/verify$/, body: false, async run({session, done, fail}) {
      if (!await sessions.lock(session.digest)) return fail(401, 'Sign in to continue', 'signin');
      done(200, {ok: true});
    }},
    // The one-time challenge a passkey signs to check it is you. It is tied to this session and counts against the same limits.
    {method: 'POST', pattern: /^\/v1\/me\/verify\/passkey$/, body: false, async run({userId, session, done, fail}) {
      if (!factors.passkeys) return fail(503, 'Passkeys are not set up on this server', 'unavailable');
      if (limits) {
        let held = 0;
        for (const key of [bucketKey('verify-session', session.digest), bucketKey('verify-user', userId)]) held = Math.max(held, await limits.check(key));
        if (held) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(held)});
      }
      const options = await factors.passkeys.beginAssertion(userId, 'verify:' + session.digest);
      if (!options) return fail(409, 'You have no passkey to check', 'no_passkey');
      done(200, options);
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/authenticator$/, body: false, recent: true, verify: true, spend: 'factorSetup', async run({userId, done, fail}) {
      if (!factors.available) return fail(503, unavailable, 'unavailable');
      const secret = await guarded(fail, () => factors.totp.begin(userId));
      if (secret === undefined) return;
      if (secret === null) return fail(409, 'An authenticator is already set up. Remove it before setting up another', 'factor_exists');
      const account = await people.account(userId);
      done(200, {secret: base32Encode(secret), uri: otpauthUri({secret, account: account?.email ?? account?.signInEmail ?? 'account'})});
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/authenticator\/confirm$/, body: true, recent: true, verify: true, spend: 'factorCode', async run({userId, input, from, done, fail}) {
      if (typeof input.code !== 'string') return fail(400, 'Send the code from your authenticator app', 'code');
      // Only the first factor brings recovery codes; adding another leaves the saved ones alone.
      const first = !await factors.hasFactor(userId);
      const result = await guarded(fail, () => factors.totp.confirm(userId, input.code, from));
      if (result === undefined) return;
      if (result === 'none') return fail(409, 'No setup is waiting. Start again', 'no_setup');
      if (result === 'wrong') return fail(400, 'That code is not valid. Check the time on your phone and try the next one', 'code');
      done(200, {ok: true, ...(first ? {recovery: await factors.recovery.regenerate(userId, from)} : {})});
    }},
    // Passkeys: the browser makes one for the options this sends, and the second call keeps it. Both are protected
    // actions for a person who already has a factor, and need a recent sign-in for everyone else.
    {method: 'POST', pattern: /^\/v1\/me\/factors\/passkeys\/options$/, body: false, recent: true, verify: true, spend: 'factorSetup', async run({userId, done, fail}) {
      if (!factors.passkeys) return fail(503, 'Passkeys are not set up on this server', 'unavailable');
      const account = await people.account(userId);
      const options = await factors.passkeys.beginRegistration(userId, {account: account?.email ?? account?.signInEmail ?? 'account', displayName: account?.name ?? ''});
      if (!options) return fail(409, 'You already have ' + factors.passkeys.limit + ' passkeys. Remove one to add another', 'passkey_limit');
      done(200, options);
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/passkeys$/, body: true, recent: true, verify: true, spend: 'factorCode', async run({userId, input, from, done, fail}) {
      if (!factors.passkeys) return fail(503, 'Passkeys are not set up on this server', 'unavailable');
      if (!input.credential || typeof input.credential !== 'object') return fail(400, 'Send the passkey the browser made', 'credential');
      const {result, first} = await factors.passkeys.finishRegistration(userId, input.credential, input.name, from);
      if (result === 'limit') return fail(409, 'You already have ' + factors.passkeys.limit + ' passkeys. Remove one to add another', 'passkey_limit');
      if (result === 'exists') return fail(409, 'That passkey is already registered', 'passkey_exists');
      if (result !== 'added') return fail(400, 'That passkey could not be checked. Try adding it again', 'passkey');
      // The first factor brings recovery codes, shown once; later ones leave the codes as they are.
      done(200, {ok: true, ...(first ? {recovery: await factors.recovery.regenerate(userId, from)} : {})});
    }},
    {method: 'DELETE', pattern: /^\/v1\/me\/factors\/passkeys\/([\w-]{1,1400})$/, body: false, recent: true, verify: true, async run({userId, id, from, done, fail}) {
      const removed = factors.passkeys ? await guarded(fail, () => factors.passkeys.remove(userId, id, from)) : false;
      if (removed === undefined) return;
      if (!removed) return fail(404, 'There is no such passkey', 'not_found');
      done(200, {ok: true});
    }},
    {method: 'DELETE', pattern: /^\/v1\/me\/factors\/authenticator$/, body: false, recent: true, verify: true, async run({userId, from, done, fail}) {
      const removed = await guarded(fail, () => factors.totp.remove(userId, from));
      if (removed === undefined) return;
      if (!removed) return fail(404, 'There is no authenticator to remove', 'not_found');
      done(200, {ok: true});
    }},
    {method: 'POST', pattern: /^\/v1\/me\/factors\/recovery$/, body: false, recent: true, verify: true, spend: 'factorSetup', async run({userId, from, done, fail}) {
      const codes = await factors.recovery.regenerate(userId, from);
      if (!codes) return fail(409, 'Recovery codes back up a second factor. Set one up first', 'no_factor');
      done(200, {ok: true, recovery: codes});
    }},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
