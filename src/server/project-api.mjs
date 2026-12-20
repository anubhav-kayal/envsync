import {answer, createRouteRunner, forbidden, identifier} from './api-routes.mjs';
import {cleanName} from './organizations.mjs';
import {cleanDescription} from './workspaces.mjs';

const noName = 'Use a name of 1 to 100 characters';
const noDescription = 'Use a description of up to 500 characters';

/** The routes of the projects made in the dashboard: listing and making them in a workspace, reading and editing one. */
export function createProjectApi({data, sessions, origin, trustedProxies}) {
  const inWorkspace = new RegExp('^/v1/workspaces/' + identifier + '/projects$');
  const one = new RegExp('^/v1/projects/' + identifier + '$');
  const outcome = (done, fail, status = 200) => result => {
    if (result.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
    if (result.decision === 'forbid') return fail(403, forbidden, 'forbidden');
    return done(status, result.items ? {items: result.items} : result.item);
  };

  const routes = [
    {method: 'GET', pattern: inWorkspace, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.list(userId, id))},
    {method: 'POST', pattern: inWorkspace, body: true, async run({userId, id, input, from, done, fail}) {
      const name = cleanName(input.name);
      const description = cleanDescription(input.description ?? '');
      if (!name) return fail(400, noName, 'name');
      if (description === null) return fail(400, noDescription, 'description');
      outcome(done, fail, 201)(await data.create(userId, id, {name, description}, from));
    }},
    {method: 'GET', pattern: one, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.get(userId, id))},
    {method: 'PATCH', pattern: one, body: true, async run({userId, id, input, from, done, fail}) {
      const changes = {};
      if (input.name !== undefined && !(changes.name = cleanName(input.name))) return fail(400, noName, 'name');
      if (input.description !== undefined && (changes.description = cleanDescription(input.description)) === null) return fail(400, noDescription, 'description');
      if (!Object.keys(changes).length) return fail(400, 'Send a name or a description', 'body');
      outcome(done, fail)(await data.update(userId, id, changes, from));
    }},
    {method: 'DELETE', pattern: one, body: false, run: async ({userId, id, from, done, fail}) => answer(await data.remove(userId, id, from), done, fail)},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies});
}
