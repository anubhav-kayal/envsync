import {clientAddress} from './client-address.mjs';
import {memberRoles} from './org-members.mjs';
import {AddressInUse, OwnedLimit, addressFromName, cleanAddress, cleanName} from './organizations.mjs';
import {changeProblem, readCookie, recentProblem, sessionCookieName} from './sessions.mjs';

const identifier = '([\\w-]{1,64})';
const forbidden = 'You do not have permission to do this';
const problems = {
  target: [404, 'That person is not a member of this organization', 'target'],
  owner: [400, 'The owner changes only by a transfer', 'owner'],
  self: [400, 'Use leave to leave an organization', 'self'],
};

/**
 * The organization routes, for signed-in people only. Every change needs the exact origin first, then a live
 * session; a person who is not in an organization is told it does not exist, the same as for one that does not.
 * @param {{data: ReturnType<typeof import('./organizations.mjs').postgresOrganizations>,
 *   members: ReturnType<typeof import('./org-members.mjs').postgresMembers>,
 *   sessions: {find(token: string | undefined): Promise<{userId: string, authenticatedAt: Date | string} | null>},
 *   origin: string, trustedProxies?: {trusts(address: string): boolean}}} options
 */
export function createOrganizationApi({data, members, sessions, origin, trustedProxies}) {
  /**
   * Each route: method, path pattern, whether it carries a JSON body, whether it needs a recent sign-in, and what it does.
   * `run` answers through `done(status, body)` or `fail(status, title, code)`.
   * @type {{method: string, pattern: RegExp, body: boolean, recent?: boolean,
   *   run(call: {userId: string, id: string, target: string, input: any, from: string | null, done(status: number, body: unknown): void, fail(status: number, title: string, code: string): void}): Promise<void>}[]}
   */
  const routes = [
    {method: 'GET', pattern: /^\/v1\/organizations$/, body: false, run: async ({userId, done}) => done(200, {items: await data.list(userId)})},
    {method: 'POST', pattern: /^\/v1\/organizations$/, body: true, async run({userId, input, from, done, fail}) {
      const name = cleanName(input.name);
      if (!name) return fail(400, 'Use a name of 1 to 100 characters', 'name');
      const address = input.address === undefined ? addressFromName(name) : cleanAddress(input.address);
      if (!address) return fail(400, 'Use an address of lower-case letters, digits, dots, hyphens and underscores', 'address');
      try {
        done(201, await data.create(userId, {name, address}, from));
      } catch (error) {
        if (error instanceof AddressInUse) return fail(409, 'That address is already used', 'address_taken');
        if (error instanceof OwnedLimit) return fail(409, 'You own as many organizations as one person may', 'organization_limit');
        throw error;
      }
    }},
    {method: 'GET', pattern: new RegExp('^/v1/organizations/' + identifier + '$'), body: false, async run({userId, id, done, fail}) {
      const found = await data.get(userId, id);
      return found ? done(200, found) : fail(404, 'Resource not found', 'not_found');
    }},
    {method: 'PATCH', pattern: new RegExp('^/v1/organizations/' + identifier + '$'), body: true, async run({userId, id, input, from, done, fail}) {
      const changes = {};
      if (input.name !== undefined) {
        changes.name = cleanName(input.name);
        if (!changes.name) return fail(400, 'Use a name of 1 to 100 characters', 'name');
      }
      if (input.address !== undefined) {
        changes.address = cleanAddress(input.address);
        if (!changes.address) return fail(400, 'Use an address of lower-case letters, digits, dots, hyphens and underscores', 'address');
      }
      if (!Object.keys(changes).length) return fail(400, 'Send a name or an address', 'body');
      try {
        const outcome = await data.update(userId, id, changes, from);
        if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
        if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
        done(200, await data.get(userId, id));
      } catch (error) {
        if (error instanceof AddressInUse) return fail(409, 'That address is already used', 'address_taken');
        throw error;
      }
    }},
    {method: 'POST', pattern: new RegExp('^/v1/organizations/' + identifier + '/transfer$'), body: true, recent: true, async run({userId, id, input, from, done, fail}) {
      if (typeof input.userId !== 'string' || !input.userId || input.userId.length > 200) return fail(400, 'Choose a member of this organization', 'target');
      const outcome = await data.transfer(userId, id, input.userId, from);
      if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
      if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
      if (outcome.problem) return fail(400, 'Choose a member of this organization', 'target');
      done(200, await data.get(userId, id));
    }},
    {method: 'GET', pattern: new RegExp('^/v1/organizations/' + identifier + '/members$'), body: false, async run({userId, id, done, fail}) {
      const outcome = await members.list(userId, id);
      if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
      if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
      done(200, {items: outcome.items});
    }},
    {method: 'PATCH', pattern: new RegExp('^/v1/organizations/' + identifier + '/members/' + identifier + '$'), body: true, async run({userId, id, target, input, from, done, fail}) {
      if (!memberRoles.includes(input.role)) return fail(400, 'Use administrator or member', 'role');
      answer(await members.setRole(userId, id, target, input.role, from), done, fail);
    }},
    {method: 'DELETE', pattern: new RegExp('^/v1/organizations/' + identifier + '/members/' + identifier + '$'), body: false, async run({userId, id, target, from, done, fail}) {
      answer(await members.remove(userId, id, target, from), done, fail);
    }},
    {method: 'POST', pattern: new RegExp('^/v1/organizations/' + identifier + '/leave$'), body: false, async run({userId, id, from, done, fail}) {
      answer(await members.leave(userId, id, from), done, fail);
    }},
  ];

  /** The answer for a change that returns only whether it happened. */
  const answer = (outcome, done, fail) => {
    if (outcome.problem) return fail(...problems[outcome.problem]);
    if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
    if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
    done(200, {ok: true});
  };

  return {
    /** Answers an organization route and returns true; returns false for any other request. */
    async route({request, response, url, parseBody, reply, problem}) {
      if (!url.pathname.startsWith('/v1/organizations')) return false;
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
      await route.run({userId: session.userId, id, target, input, from, done: (status, body) => reply(response, status, body), fail});
      return true;
    },
  };
}
