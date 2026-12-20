import {answer, createRouteRunner, forbidden, identifier} from './api-routes.mjs';
import {invitedRoles} from './invitations.mjs';
import {workspaceRoles} from './workspaces.mjs';

const problems = {
  target: [404, 'Invitation not found', 'not_found'],
  workspace: [400, 'Choose a workspace of this organization', 'workspace'],
  limit: [409, 'Too many invitations are open. Revoke some first', 'invitation_limit'],
};
const whole = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

/**
 * Reads the body of a new invitation. Defaults are an ordinary member, one use, seven days. A workspace goes with
 * a member and a workspace role, never with an administrator. Returns the input, or the code of what is wrong.
 */
export function readInvitation(input) {
  const role = input.role ?? 'member';
  const maxUses = input.maxUses ?? 1;
  const hours = input.expiresInHours ?? 168;
  if (!invitedRoles.includes(role)) return {wrong: 'role', title: 'Use administrator or member'};
  if (!whole(maxUses, 1, 100)) return {wrong: 'max_uses', title: 'Use a number of uses from 1 to 100'};
  if (!whole(hours, 1, 720)) return {wrong: 'expires', title: 'Use a lifetime of 1 to 720 hours'};
  const workspaceId = input.workspaceId ?? null;
  const workspaceRole = input.workspaceRole ?? null;
  if (workspaceId === null && workspaceRole !== null) return {wrong: 'workspace', title: 'Name the workspace as well'};
  if (workspaceId !== null) {
    if (typeof workspaceId !== 'string' || !/^[\w.-]{1,100}$/.test(workspaceId) || role !== 'member') return {wrong: 'workspace', title: 'Choose a workspace, for an ordinary member'};
    if (!workspaceRoles.includes(workspaceRole)) return {wrong: 'workspace_role', title: 'Use maintainer, consumer or viewer'};
  }
  return {role, maxUses, hours, workspaceId, workspaceRole};
}

/**
 * The routes that make, list and revoke the invitations of an organization, for signed-in people.
 * The code is in the answer to the one request that makes the invitation, with a link that carries it in the fragment.
 */
export function createInvitationApi({data, sessions, origin, trustedProxies, limits}) {
  const path = '^/v1/organizations/' + identifier + '/invitations';
  const routes = [
    {method: 'GET', pattern: new RegExp(path + '$'), body: false, async run({userId, id, done, fail}) {
      const outcome = await data.list(userId, id);
      if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
      if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
      done(200, {items: outcome.items});
    }},
    {method: 'POST', pattern: new RegExp(path + '$'), body: true, spend: 'createInvitation', async run({userId, id, input, from, done, fail}) {
      const read = readInvitation(input);
      if ('wrong' in read) return fail(400, /** @type {string} */ (read.title), /** @type {string} */ (read.wrong));
      const outcome = await data.create(userId, id, read, from);
      if (outcome.problem) return fail(...problems[outcome.problem]);
      if (outcome.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
      if (outcome.decision === 'forbid') return fail(403, forbidden, 'forbidden');
      done(201, {...outcome.item, link: origin + '/#/join/' + outcome.item.code});
    }},
    {method: 'DELETE', pattern: new RegExp(path + '/' + identifier + '$'), body: false, run: async ({userId, id, target, from, done, fail}) => answer(await data.revoke(userId, id, target, from), done, fail, problems)},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits});
}
