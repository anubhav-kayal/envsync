import {answer, createRouteRunner} from './api-routes.mjs';
import {readKeyInput} from './tokens.mjs';

const tooMany = 'You have as many live keys as one may have. Revoke one first';

/**
 * The access key routes for signed-in people. Making a key needs a sign-in within ten minutes. The key is in the
 * answer to the request that makes it and is never returned again; a list shows only a hint of each.
 * @param {{data: ReturnType<typeof import('./access-keys.mjs').postgresKeys>, sessions: any, origin: string, trustedProxies?: any}} options
 */
export function createKeyApi({data, sessions, origin, trustedProxies}) {
  const routes = [
    {method: 'GET', pattern: /^\/v1\/me\/keys$/, body: false, run: async ({userId, done}) => done(200, {items: await data.listPersonal(userId)})},
    {method: 'POST', pattern: /^\/v1\/me\/keys$/, body: true, recent: true, async run({userId, input, done, fail}) {
      const read = readKeyInput(input);
      if ('wrong' in read) return fail(400, /** @type {string} */ (read.title), /** @type {string} */ (read.wrong));
      const made = await data.createPersonal(userId, read);
      if (made.problem) return fail(409, tooMany, 'key_limit');
      done(201, {...made.item, key: made.key});
    }},
    {method: 'DELETE', pattern: /^\/v1\/me\/keys\/([\w.-]{1,100})$/, body: false, run: async ({userId, id, done, fail}) => answer(await data.revokePersonal(userId, id), done, fail)},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies});
}
