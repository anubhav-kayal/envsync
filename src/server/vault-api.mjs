import {readEnvironmentInput} from './environments.mjs';

const notFound = 'Environment not found';

/**
 * Serves the environment routes of a project: list, make, show, rename or retarget, delete. The caller has already
 * decided that the principal may do this, and passes who it is for the activity row.
 * @param {{request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, project: string, slug: string | undefined,
 *   vault: {environments: ReturnType<typeof import('./environments.mjs').postgresEnvironments>}, principal: import('./principal.mjs').Principal,
 *   address: string | null, reply: Function, problem: Function, parseBody: Function}} call
 */
export async function serveEnvironments({request, response, project, slug, vault, principal, address, reply, problem, parseBody}) {
  const {environments} = vault;
  const refuse = (outcome) => {
    if (outcome.problem === 'limit') return problem(response, 409, 'A project has at most 20 environments', {}, 'environment_limit');
    if (outcome.problem === 'slug') return problem(response, 409, 'An environment with that address exists already', {}, 'slug_taken');
    if (outcome.problem === 'target') return problem(response, 409, 'A target belongs to another environment', {}, 'target_taken');
    return problem(response, 404, notFound, {}, 'not_found');
  };
  const input = async create => {
    let body;
    try {
      body = await parseBody(request);
    } catch {
      body = null;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(response, 400, 'Send a JSON object', {}, 'body');
    const read = readEnvironmentInput(body, {create});
    if ('wrong' in read) return problem(response, 400, read.title, {}, read.wrong);
    return read;
  };
  if (!slug) {
    if (request.method === 'GET') return reply(response, 200, {items: await environments.list(project)});
    const body = await input(true);
    if (!body) return;
    const made = await environments.create(project, /** @type {any} */ (body), principal, address);
    return 'problem' in made ? refuse(made) : reply(response, 201, made.item);
  }
  if (request.method === 'GET') {
    const item = await environments.get(project, slug);
    return item ? reply(response, 200, item) : refuse({});
  }
  if (request.method === 'DELETE') {
    const done = await environments.remove(project, slug, principal, address);
    return 'problem' in done ? refuse(done) : reply(response, 200, {ok: true});
  }
  const body = await input(false);
  if (!body) return;
  const changed = await environments.update(project, slug, body, principal, address);
  return 'problem' in changed ? refuse(changed) : reply(response, 200, changed.item);
}
