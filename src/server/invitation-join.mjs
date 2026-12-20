import {createRouteRunner} from './api-routes.mjs';
import {addressBucket, clientAddress} from './client-address.mjs';
import {invitationDigest} from './invitations.mjs';
import {bucketKey, rules} from './limits.mjs';
import {changeProblem} from './sessions.mjs';

const notValid = 'That invitation is not valid';

/**
 * Looking at an invitation and accepting it. Looking needs no account, so anyone holding the code can see what it
 * offers; accepting needs a signed-in person. Every wrong code, from malformed to spent, answers the same 404 and
 * is counted against the person and the address that tried it (the address only when trusted proxies are set).
 * @param {{data: {preview(digest: string): Promise<object | null>, accept(userId: string, digest: string, from?: string | null): Promise<any>},
 *   sessions: any, origin: string, trustedProxies?: {trusts(address: string): boolean},
 *   limits: {check(key: string): Promise<number>, fail(key: string, rule: object): Promise<number>}}} options
 */
export function createJoinApi({data, sessions, origin, trustedProxies, limits}) {
  /** Seconds to wait before another try, 0 when open. */
  const wait = async keys => Math.max(0, ...await Promise.all(keys.map(key => limits.check(key))));
  /** Counts a wrong code in each bucket and answers the seconds to wait, or 0 for a plain "not valid". */
  const miss = async keys => Math.max(0, ...await Promise.all(keys.map(key => limits.fail(key, rules.invitation))));
  const limited = (fail, seconds) => fail(429, 'Too many attempts', 'limited', {'retry-after': String(seconds)});

  const routes = [{method: 'POST', pattern: /^\/v1\/invitations\/accept$/, body: true, async run({userId, input, from, done, fail}) {
    const keys = [bucketKey('invitation-user', userId), ...from ? [bucketKey('invitation-address', addressBucket(from))] : []];
    const held = await wait(keys);
    if (held) return limited(fail, held);
    const digest = invitationDigest(input.code);
    const outcome = digest ? await data.accept(userId, digest, from) : {problem: 'invalid'};
    if (outcome.problem) {
      const after = await miss(keys);
      return after ? limited(fail, after) : fail(404, notValid, 'invitation_invalid');
    }
    done(200, {joined: outcome.joined, organization: outcome.organization});
  }}];
  const accept = createRouteRunner({routes, sessions, origin, trustedProxies});

  return {
    async route(call) {
      const {request, response, url, parseBody, reply, problem} = call;
      if (url.pathname !== '/v1/invitations/preview') return accept.route(call);
      const fail = (status, title, code, headers = {}) => problem(response, status, title, headers, code);
      if (request.method !== 'POST') return fail(405, 'Method not allowed', 'method'), true;
      const refusal = changeProblem(request, origin, {json: true});
      if (refusal) return fail(refusal.status, refusal.title, refusal.code), true;
      let input = null;
      try {
        input = await parseBody(request);
      } catch {
        input = null;
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'Send a JSON object', 'body'), true;
      const keys = trustedProxies ? [bucketKey('invitation-address', addressBucket(clientAddress(request, trustedProxies)))] : [];
      const held = await wait(keys);
      if (held) return limited(fail, held), true;
      const digest = invitationDigest(input.code);
      const seen = digest ? await data.preview(digest) : null;
      if (!seen) {
        const after = await miss(keys);
        return after ? limited(fail, after) : fail(404, notValid, 'invitation_invalid'), true;
      }
      reply(response, 200, seen);
      return true;
    },
  };
}
