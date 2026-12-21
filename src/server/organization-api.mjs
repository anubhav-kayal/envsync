import {parseActivityQuery, activityItem} from './activity.mjs';
import {answer, createRouteRunner, forbidden} from './api-routes.mjs';
import {memberRoles} from './org-members.mjs';
import {AddressInUse, OwnedLimit, addressFromName, cleanAddress, cleanName} from './organizations.mjs';

const identifier = '([\\w-]{1,64})';
const problems = {
  target: [404, 'That person is not a member of this organization', 'target'],
  owner: [400, 'The owner changes only by a transfer', 'owner'],
  self: [400, 'Use leave to leave an organization', 'self'],
  elsewhere: [409, 'This person belongs to other organizations too, so only an operator can reset their second factors', 'elsewhere'],
  none: [409, 'This person has no second factor to reset', 'no_factor'],
};

/**
 * The organization routes, for signed-in people only. Every change needs the exact origin first, then a live
 * session; a person who is not in an organization is told it does not exist, the same as for one that does not.
 * @param {{data: ReturnType<typeof import('./organizations.mjs').postgresOrganizations>,
 *   members: ReturnType<typeof import('./org-members.mjs').postgresMembers>,
 *   sessions: {find(token: string | undefined): Promise<{userId: string, authenticatedAt: Date | string} | null>},
 *   origin: string, trustedProxies?: {trusts(address: string): boolean}, limits?: any, factors?: any}} options
 */
export function createOrganizationApi({data, members, sessions, origin, trustedProxies, limits, factors = undefined}) {
  /**
   * Each route: method, path pattern, whether it carries a JSON body, whether it needs a recent sign-in, and what it does.
   * `run` answers through `done(status, body)` or `fail(status, title, code)`.
   * @type {{method: string, pattern: RegExp, body: boolean, recent?: boolean, verify?: boolean, spend?: string, atomic?: boolean,
   *   run(call: {userId: string, id: string, target: string, input: any, query: URLSearchParams, from: string | null, done(status: number, body: unknown): void, fail(status: number, title: string, code: string): void}): Promise<void>}[]}
   */
  const routes = [
    {method: 'GET', pattern: /^\/v1\/organizations$/, body: false, run: async ({userId, done}) => done(200, {items: await data.list(userId)})},
    {method: 'POST', pattern: /^\/v1\/organizations$/, body: true, spend: 'createOrganization', async run({userId, input, from, done, fail}) {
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
      if (input.requireSecondFactor !== undefined) {
        if (typeof input.requireSecondFactor !== 'boolean') return fail(400, 'Send true or false for requireSecondFactor', 'rule');
        changes.requireSecondFactor = input.requireSecondFactor;
      }
      if (!Object.keys(changes).length) return fail(400, 'Send a name, an address or requireSecondFactor', 'body');
      try {
        const outcome = await data.update(userId, id, changes, from);
        if (outcome.problem === 'owner_factor') return fail(409, 'Set up a second factor for your own account before you require one of everyone', 'owner_needs_factor');
        if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
        if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
        done(200, await data.get(userId, id));
      } catch (error) {
        if (error instanceof AddressInUse) return fail(409, 'That address is already used', 'address_taken');
        throw error;
      }
    }},
    {method: 'GET', pattern: new RegExp('^/v1/organizations/' + identifier + '/activity$'), body: false, async run({userId, id, query, done, fail}) {
      const filter = parseActivityQuery(query);
      if (!filter) return fail(400, 'Invalid activity filter', 'filter');
      const outcome = await data.activity(userId, id, filter);
      if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
      if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
      done(200, {items: outcome.items.map(activityItem), next: outcome.next});
    }},
    {method: 'DELETE', pattern: new RegExp('^/v1/organizations/' + identifier + '$'), body: false, recent: true, verify: true, run: async ({userId, id, from, done, fail}) => answer(await data.remove(userId, id, from), done, fail)},
    {method: 'POST', pattern: new RegExp('^/v1/organizations/' + identifier + '/transfer$'), body: true, recent: true, verify: true, async run({userId, id, input, from, done, fail}) {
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
      answer(await members.setRole(userId, id, target, input.role, from), done, fail, problems);
    }},
    {method: 'DELETE', pattern: new RegExp('^/v1/organizations/' + identifier + '/members/' + identifier + '$'), body: false, async run({userId, id, target, query, from, done, fail}) {
      // ?revokeKeys=true takes the service keys the person made with them; GET .../service-keys lists those first.
      const outcome = await members.remove(userId, id, target, from, {revokeKeys: query.get('revokeKeys') === 'true'});
      if (outcome.decision === 'allow' && outcome.revoked !== undefined) return done(200, {ok: true, revokedKeys: outcome.revoked});
      answer(outcome, done, fail, problems);
    }},
    // A protected action with its own, tighter limit: it leaves an account open to its password alone.
    {method: 'POST', pattern: new RegExp('^/v1/organizations/' + identifier + '/members/' + identifier + '/reset-factors$'), body: false, recent: true, verify: true, spend: 'memberReset', atomic: true, async run({userId, id, target, from, done, fail}) {
      answer(await members.resetFactors(userId, id, target, from), done, fail, problems);
    }},
    {method: 'POST', pattern: new RegExp('^/v1/organizations/' + identifier + '/leave$'), body: false, async run({userId, id, from, done, fail}) {
      answer(await members.leave(userId, id, from), done, fail, problems);
    }},
  ];

  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
