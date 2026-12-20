import {answer, createRouteRunner, forbidden, identifier} from './api-routes.mjs';
import {cleanName} from './organizations.mjs';
import {cleanDescription} from './workspaces.mjs';

const noName = 'Use a name of 1 to 100 characters';
const noDescription = 'Use a description of up to 500 characters';

/** The routes of the projects made in the dashboard: listing and making them in a workspace, reading and editing one. */
export function createProjectApi({data, access, sessions, origin, trustedProxies, limits, factors = undefined}) {
  const inWorkspace = new RegExp('^/v1/workspaces/' + identifier + '/projects$');
  const one = new RegExp('^/v1/projects/' + identifier + '$');
  const restriction = new RegExp('^/v1/projects/' + identifier + '/restriction$');
  const fileCredentials = new RegExp('^/v1/projects/' + identifier + '/file-credentials$');
  const people = new RegExp('^/v1/projects/' + identifier + '/people$');
  const person = new RegExp('^/v1/projects/' + identifier + '/people/' + identifier + '$');
  const move = new RegExp('^/v1/projects/' + identifier + '/move$');
  const problems = {target: [400, 'Choose a member of this project\'s workspace', 'target']};
  const outcome = (done, fail, status = 200) => result => {
    if (result.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
    if (result.decision === 'forbid') return fail(403, forbidden, 'forbidden');
    return done(status, result.items ? {items: result.items} : result.item);
  };

  const routes = [
    {method: 'GET', pattern: inWorkspace, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.list(userId, id))},
    {method: 'POST', pattern: inWorkspace, body: true, spend: 'createProject', async run({userId, id, input, from, done, fail}) {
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
    {method: 'DELETE', pattern: one, body: false, verify: true, run: async ({userId, id, from, done, fail}) => answer(await data.remove(userId, id, from), done, fail)},
    {method: 'PUT', pattern: restriction, body: true, async run({userId, id, input, from, done, fail}) {
      if (typeof input.restricted !== 'boolean') return fail(400, 'Say true or false for restricted', 'restricted');
      outcome(done, fail)(await access.setRestricted(userId, id, input.restricted, from));
    }},
    {method: 'PUT', pattern: fileCredentials, body: true, async run({userId, id, input, from, done, fail}) {
      if (typeof input.accept !== 'boolean') return fail(400, 'Say true or false for accept', 'accept');
      outcome(done, fail)(await access.setFileCredentials(userId, id, input.accept, from));
    }},
    {method: 'GET', pattern: people, body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await access.people(userId, id))},
    {method: 'PUT', pattern: person, body: false, run: async ({userId, id, target, from, done, fail}) => answer(await access.allow(userId, id, target, from), done, fail, problems)},
    {method: 'DELETE', pattern: person, body: false, run: async ({userId, id, target, from, done, fail}) => answer(await access.disallow(userId, id, target, from), done, fail, problems)},
    {method: 'POST', pattern: move, body: true, async run({userId, id, input, from, done, fail}) {
      if (typeof input.workspaceId !== 'string' || !/^[\w.-]{1,100}$/.test(input.workspaceId)) return fail(400, 'Choose a workspace of this organization', 'target');
      answer(await access.move(userId, id, input.workspaceId, from), done, fail, {target: [400, 'Choose another workspace of this organization', 'target']});
    }},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
