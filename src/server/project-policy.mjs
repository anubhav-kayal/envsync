import {readPolicy} from '../policy.mjs';
import {policyEvent} from './activity.mjs';

function mergePolicy(previous, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new TypeError();
  const candidate = {...previous};
  for (const [key, value] of Object.entries(changes)) {
    if (!['mode', 'blockingRules', 'requireFreshInventory'].includes(key)) throw new TypeError();
    if (value === null) delete candidate[key];
    else candidate[key] = value;
  }
  readPolicy(JSON.stringify(candidate));
  return candidate;
}

/** `principal` and `address` say who is editing, for the activity row stored with the new version. */
export async function servePolicy({request, response, project, store, reply, problem, parseBody, principal, address = null}) {
  const current = await store.getPolicy(project) ?? {version: 0, policy: {}};
  if (request.method === 'GET') {
    return reply(response, 200, current, 'application/json', {etag: '"' + current.version + '"'});
  }

  const tag = request.headers['if-match'];
  if (tag === undefined) return problem(response, 428, 'An If-Match version is required');
  if (tag !== '"' + current.version + '"') return problem(response, 412, 'Project policy changed');
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/merge-patch+json') {
    return problem(response, 415, 'Expected a JSON merge patch');
  }
  let policy;
  let changed;
  try {
    const changes = await parseBody(request);
    policy = mergePolicy(current.policy, changes);
    changed = Object.keys(changes).sort();
  } catch {
    return problem(response, 400, 'Invalid project policy');
  }
  const saved = await store.updatePolicy(project, current.version, policy, policyEvent(principal, address, project, current.version, changed));
  if (!saved) return problem(response, 412, 'Project policy changed');
  return reply(response, 200, saved, 'application/json', {etag: '"' + saved.version + '"'});
}
