import {clientAddress} from './client-address.mjs';
import {bucketKey, rules} from './limits.mjs';
import {changeProblem, readCookie, recentProblem, sessionCookieName} from './sessions.mjs';

/** Segment of a route pattern that captures an identifier. */
export const identifier = '([\\w.-]{1,100})';
export const forbidden = 'You do not have permission to do this';
const notFound = 'Resource not found';

/** The answer for a result of the shape `{decision}` or `{problem}`; `problems` maps a problem name to [status, title, code]. */
export function answer(outcome, done, fail, problems = {}) {
  if (outcome.problem) return fail(...problems[outcome.problem]);
  if (outcome.decision === 'hide') return fail(404, notFound, 'not_found');
  if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
  return done(200, {ok: true});
}

/**
 * Serves a list of routes for signed-in people. Every change needs the exact origin first, then a live session;
 * a person who may not see something is told it does not exist, the same as when it does not.
 * Each route is {method, pattern, body (carries JSON), recent (needs a recent sign-in), spend (the name of a rule in
 * `rules` that counts the person's attempts, for routes that make things), run}; `run` answers through
 * `done(status, body)` or `fail(status, title, code)` and receives the first two captures as `id` and `target`.
 * @param {{routes: {method: string, pattern: RegExp, body: boolean, recent?: boolean, spend?: string,
 *   run(call: {userId: string, id: string, target: string, input: any, query: URLSearchParams, from: string | null, done(status: number, body: unknown): void, fail(status: number, title: string, code: string): void}): Promise<void | unknown>}[],
 *   sessions: {find(token: string | undefined): Promise<{userId: string, authenticatedAt: Date | string} | null>},
 *   origin: string, trustedProxies?: {trusts(address: string): boolean},
 *   limits?: {check(key: string): Promise<number>, fail(key: string, rule: {max: number, window: number, block: number}): Promise<number>}}} options
 */
export function createRouteRunner({routes, sessions, origin, trustedProxies, limits}) {
  return {
    /** Answers a request one of the routes matches and returns true; returns false for any other request. */
    async route({request, response, url, parseBody, reply, problem}) {
      const matching = routes.filter(route => route.pattern.test(url.pathname));
      if (!matching.length) return false;
      const fail = (status, title, code, headers = {}) => problem(response, status, title, headers, code);
      const route = matching.find(candidate => candidate.method === request.method);
      if (!route) return fail(405, 'Method not allowed', 'method'), true;
      const refusal = request.method === 'GET' ? null : changeProblem(request, origin, {json: route.body});
      if (refusal) return fail(refusal.status, refusal.title, refusal.code), true;
      const session = await sessions.find(readCookie(request, sessionCookieName));
      if (!session) return fail(401, 'Sign in to continue', 'signin'), true;
      const stale = route.recent ? recentProblem(session) : null;
      if (stale) return fail(stale.status, stale.title, stale.code), true;
      if (route.spend && limits) {
        const bucket = bucketKey(route.spend, session.userId);
        let wait = 0;
        try {
          wait = await limits.check(bucket);
          if (!wait) await limits.fail(bucket, /** @type {Record<string, any>} */ (rules)[route.spend]);
        } catch {
          // A limit store outage must not stop people working; the limit resumes with the store.
          wait = 0;
        }
        if (wait) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(wait)}), true;
      }
      let input = null;
      if (route.body) {
        try {
          input = await parseBody(request);
        } catch {
          input = null;
        }
        if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'Send a JSON object', 'body'), true;
      }
      const [, id = '', target = ''] = /** @type {RegExpExecArray} */ (route.pattern.exec(url.pathname));
      const from = trustedProxies ? clientAddress(request, trustedProxies) : null;
      await route.run({userId: session.userId, id, target, input, query: url.searchParams, from, done: (status, body) => reply(response, status, body), fail});
      return true;
    },
  };
}

/** One set of routes made of several: each is tried in order until one answers. */
export function combineRoutes(...apis) {
  return {
    async route(call) {
      for (const api of apis) if (await api.route(call)) return true;
      return false;
    },
  };
}
