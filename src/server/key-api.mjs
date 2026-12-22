import {answer, createRouteRunner, forbidden, identifier} from './api-routes.mjs';
import {readKeyInput} from './tokens.mjs';

/** A key that can read values is a protected action: it asks for a fresh second factor of a person who has one. */
const readsValues = input => Array.isArray(input?.permissions) && input.permissions.includes('values:read');
const tooMany = 'You have as many live keys as one may have. Revoke one first';

/**
 * The access key routes for signed-in people. Making a key needs a sign-in within ten minutes. The key is in the
 * answer to the request that makes it and is never returned again; a list shows only a hint of each.
 * @param {{data: ReturnType<typeof import('./access-keys.mjs').postgresKeys>, sessions: any, origin: string, trustedProxies?: any, limits?: any, factors?: any}} options
 */
export function createKeyApi({data, sessions, origin, trustedProxies, limits, factors = undefined}) {
  const outcome = (done, fail) => result => {
    if (result.decision === 'hide') return fail(404, 'Resource not found', 'not_found');
    if (result.decision === 'forbid') return fail(403, forbidden, 'forbidden');
    return done(200, {items: result.items});
  };
  // Without a second factor a person cannot read values, so they cannot make a key that reads them either.
  const lacksFactor = async (userId, input) => readsValues(input) && factors && !await factors.hasFactor(userId);
  const needsFactor = 'Set up a second factor to make a key that reads stored values';
  const routes = [
    {method: 'GET', pattern: /^\/v1\/me\/keys$/, body: false, run: async ({userId, done}) => done(200, {items: await data.listPersonal(userId)})},
    {method: 'POST', pattern: /^\/v1\/me\/keys$/, body: true, recent: true, verify: readsValues, spend: 'createKey', async run({userId, input, done, fail}) {
      if (await lacksFactor(userId, input)) return fail(403, needsFactor, 'factor_required');
      const read = readKeyInput(input);
      if ('wrong' in read) return fail(400, /** @type {string} */ (read.title), /** @type {string} */ (read.wrong));
      const made = await data.createPersonal(userId, read);
      if (made.problem) return fail(409, tooMany, 'key_limit');
      done(201, {...made.item, key: made.key});
    }},
    {method: 'GET', pattern: new RegExp('^/v1/projects/' + identifier + '/keys$'), body: false, run: async ({userId, id, done, fail}) => outcome(done, fail)(await data.listService(userId, id))},
    {method: 'POST', pattern: new RegExp('^/v1/projects/' + identifier + '/keys$'), body: true, recent: true, verify: readsValues, spend: 'createKey', async run({userId, id, input, from, done, fail}) {
      if (await lacksFactor(userId, input)) return fail(403, needsFactor, 'factor_required');
      const read = readKeyInput(input, undefined, {service: true});
      if ('wrong' in read) return fail(400, /** @type {string} */ (read.title), /** @type {string} */ (read.wrong));
      const made = await data.createService(userId, id, read, from);
      if (made.problem === 'factor') return fail(403, 'This organization requires a second factor. Set one up on your account before you make a service key', 'factor_required');
      if (made.problem) return fail(409, 'The project has as many live keys as one may have. Revoke one first', 'key_limit');
      if (made.decision !== 'allow') return outcome(done, fail)(made);
      done(201, {...made.item, key: made.key});
    }},
    {method: 'DELETE', pattern: new RegExp('^/v1/projects/' + identifier + '/keys/' + identifier + '$'), body: false, run: async ({userId, id, target, from, done, fail}) => answer(await data.revokeService(userId, id, target, from), done, fail)},
    // The prompt before a person is removed: the live service keys they made, so the one removing them can take those too.
    {method: 'GET', pattern: new RegExp('^/v1/organizations/' + identifier + '/members/' + identifier + '/service-keys$'), body: false, run: async ({userId, id, target, done, fail}) => outcome(done, fail)(await data.madeBy(userId, id, target))},
    {method: 'DELETE', pattern: /^\/v1\/me\/keys\/([\w.-]{1,100})$/, body: false, run: async ({userId, id, done, fail}) => answer(await data.revokePersonal(userId, id), done, fail)},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
