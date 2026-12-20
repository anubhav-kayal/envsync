import {answer, createRouteRunner, forbidden, identifier} from './api-routes.mjs';
import {NameInUse, cleanDescription, workspaceRoles} from './workspaces.mjs';
import {cleanName} from './organizations.mjs';

const problems = {target: [400, 'Choose an ordinary member of this organization who is in this workspace', 'target']};
const noName = 'Use a name of 1 to 100 characters';
const noDescription = 'Use a description of up to 500 characters';

/** The workspace routes: workspaces of an organization, and the people listed in each. For signed-in people only. */
export function createWorkspaceApi({data, sessions, origin, trustedProxies, limits}) {
  const inOrganization = new RegExp('^/v1/organizations/' + identifier + '/workspaces$');
  const one = new RegExp('^/v1/workspaces/' + identifier + '$');
  const people = new RegExp('^/v1/workspaces/' + identifier + '/members$');
  const person = new RegExp('^/v1/workspaces/' + identifier + '/members/' + identifier + '$');
  const outcome = (done, fail) => result => {
    if (result.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
    if (result.decision === 'forbid') return fail(403, forbidden, 'forbidden');
    return result.items ? done(200, {items: result.items}) : done(200, result.item);
  };
  const conflict = fail => error => {
    if (error instanceof NameInUse) return fail(409, 'A workspace with that name exists already', 'name_taken');
    throw error;
  };

  const routes = [
    {method: 'GET', pattern: inOrganization, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.list(userId, id))},
    {method: 'POST', pattern: inOrganization, body: true, spend: 'createWorkspace', async run({userId, id, input, from, done, fail}) {
      const name = cleanName(input.name);
      const description = cleanDescription(input.description ?? '');
      if (!name) return fail(400, noName, 'name');
      if (description === null) return fail(400, noDescription, 'description');
      const result = await data.create(userId, id, {name, description}, from).catch(conflict(fail));
      if (result) outcome((_, item) => done(201, item), fail)(result);
    }},
    {method: 'GET', pattern: one, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.get(userId, id))},
    {method: 'PATCH', pattern: one, body: true, async run({userId, id, input, from, done, fail}) {
      const changes = {};
      if (input.name !== undefined && !(changes.name = cleanName(input.name))) return fail(400, noName, 'name');
      if (input.description !== undefined && (changes.description = cleanDescription(input.description)) === null) return fail(400, noDescription, 'description');
      if (!Object.keys(changes).length) return fail(400, 'Send a name or a description', 'body');
      const result = await data.update(userId, id, changes, from).catch(conflict(fail));
      if (result) outcome(done, fail)(result);
    }},
    {method: 'DELETE', pattern: one, body: false, run: async ({userId, id, from, done, fail}) => answer(await data.remove(userId, id, from), done, fail)},
    {method: 'GET', pattern: people, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.members(userId, id))},
    {method: 'PUT', pattern: person, body: true, async run({userId, id, target, input, from, done, fail}) {
      if (!workspaceRoles.includes(input.role)) return fail(400, 'Use maintainer, consumer or viewer', 'role');
      answer(await data.setMember(userId, id, target, input.role, from), done, fail, problems);
    }},
    {method: 'DELETE', pattern: person, body: false, run: async ({userId, id, target, from, done, fail}) => answer(await data.removeMember(userId, id, target, from), done, fail, problems)},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits});
}
