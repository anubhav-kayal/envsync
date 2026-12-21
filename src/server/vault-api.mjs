import {formatDotenv} from '../dotenv.mjs';
import {maxEnvironmentBytes} from '../vault-limits.mjs';
import {readEnvironmentInput} from './environments.mjs';
import {readValuesInput} from './values.mjs';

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

/** A save may carry the whole environment, and a little over for its structure. */
const saveLimit = maxEnvironmentBytes + 256 * 1024;

const saveProblems = {
  key_missing: [409, 'A name to rename is not stored in this environment'],
  name_taken: [409, 'A name to rename to is stored already'],
  too_many: [409, 'An environment holds at most 1000 variables'],
  too_large: [413, 'An environment holds at most 4 MiB of names and values'],
};

/**
 * Serves the values of one environment. A save (PATCH) changes names and values and answers with counts only; it needs
 * the revision the caller saw in If-Match, and a stale one writes nothing. The caller has already decided the principal may.
 * @param {{request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, project: string, slug: string,
 *   vault: {values: ReturnType<typeof import('./values.mjs').postgresValues>}, principal: import('./principal.mjs').Principal,
 *   address: string | null, reply: Function, problem: Function, parseBody: Function}} call
 */
export async function serveValues({request, response, project, slug, vault, principal, address, reply, problem, parseBody}) {
  const tag = request.headers['if-match'];
  if (tag === undefined) return problem(response, 428, 'An If-Match revision is required', {}, 'revision_required');
  const given = /^"(\d{1,9})"$/.exec(String(tag));
  if (!given) return problem(response, 400, 'If-Match is the revision in quotes, such as "3"', {}, 'if_match');
  let body;
  try {
    body = await parseBody(request, saveLimit);
  } catch {
    body = undefined;
  }
  if (body === null) return problem(response, 413, 'A save is at most 4 MiB', {}, 'too_large');
  if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(response, 400, 'Send a JSON object', {}, 'body');
  const changes = readValuesInput(body);
  if ('wrong' in changes) return problem(response, 400, changes.title, {}, changes.wrong);
  const saved = await vault.values.save(project, slug, changes, Number(given[1]), principal, address);
  if (!('problem' in saved)) return reply(response, 200, saved, 'application/json', {etag: '"' + saved.revision + '"'});
  if (saved.problem === 'missing') return problem(response, 404, notFound, {}, 'not_found');
  if (saved.problem === 'stale') return problem(response, 412, 'This environment changed since you read it', {etag: '"' + saved.revision + '"'}, 'revision_stale');
  const [status, title] = saveProblems[saved.problem];
  return problem(response, status, title, {}, saved.problem);
}

/**
 * Serves the stored values of one environment for reading, as `?format=json` (the default), `dotenv` or `names`. Names
 * need only the right to see the project; values need the right to read them, which the caller has already decided,
 * and are recorded in activity before they are sent. `ETag` is the revision, and a repeat with `If-None-Match` is a 304.
 * @param {{request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, project: string, slug: string, format: string | null,
 *   vault: {values: ReturnType<typeof import('./values.mjs').postgresValues>}, principal: import('./principal.mjs').Principal,
 *   address: string | null, reply: Function, problem: Function}} call
 */
export async function readValues({request, response, project, slug, format, vault, principal, address, reply, problem}) {
  const kind = format ?? 'json';
  if (!['json', 'dotenv', 'names'].includes(kind)) return problem(response, 400, 'Use format json, dotenv or names', {}, 'format');
  const held = /^"(\d{1,9})"$/.exec(String(request.headers['if-none-match'] ?? ''));
  const result = kind === 'names' ? await vault.values.names(project, slug)
    : await vault.values.read(project, slug, {format: kind, ifNoneMatch: held ? Number(held[1]) : null, actor: principal, address});
  if ('problem' in result) return problem(response, 404, notFound, {}, 'not_found');
  const etag = '"' + result.revision + '"';
  if ('notModified' in result) {
    response.writeHead(304, {etag, 'cache-control': 'no-store'});
    return response.end();
  }
  if ('names' in result) return reply(response, 200, {revision: result.revision, names: result.names}, 'application/json', {etag});
  if (kind === 'dotenv') {
    response.writeHead(200, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', etag});
    return response.end(formatDotenv(result.entries));
  }
  return reply(response, 200, {revision: result.revision, values: Object.fromEntries(result.entries)}, 'application/json', {etag});
}

/**
 * Serves the live key list of an environment as an inventory snapshot, so doctor, guard and drift can read it without
 * values. `?scope=` names the scope the snapshot answers to and defaults to the environment's address. It needs only
 * the right to read names, and a name with a dot or hyphen is left out because no contract can name it.
 * @param {{response: import('node:http').ServerResponse, project: string, slug: string, scope: string | null,
 *   vault: {environments: ReturnType<typeof import('./environments.mjs').postgresEnvironments>}, reply: Function, problem: Function}} call
 */
export async function serveInventory({response, project, slug, scope, vault, reply, problem}) {
  if (scope !== null && !/^[\w.-]{1,100}$/.test(scope)) return problem(response, 400, 'A scope is 1 to 100 letters, digits, dots, hyphens or underscores', {}, 'scope');
  const found = await vault.environments.inventory(project, slug, scope ?? slug);
  if ('problem' in found) return problem(response, 404, notFound, {}, 'not_found');
  return reply(response, 200, found.snapshot);
}
