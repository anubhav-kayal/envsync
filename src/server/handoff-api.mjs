import {addressBucket, clientAddress} from './client-address.mjs';
import {answer, combineRoutes, createRouteRunner, identifier} from './api-routes.mjs';
import {bucketKey, rules} from './limits.mjs';
import {readHandoffInput, tokenShape} from './handoffs.mjs';

const gone = {
  expired: 'This handoff has expired',
  withdrawn: 'The sender withdrew this handoff',
  opened: 'This handoff was opened already, and it could be opened once',
};
const bodyLimit = 72 * 1024;

/**
 * The handoff routes.
 * - Signed in (a cookie, with the origin check) or a personal key that has `handoffs:write`: make one; list and withdraw your own.
 * - Anyone with the link: look at one (`/status`) and open one (`/open`). The token is in the body, never in a URL, and
 *   the key that unseals the text is never sent at all. An unknown token counts against the address that asked.
 * - Without an account, only when the operator turned it on: `/public` makes one, with its own tighter limit.
 * Answers: 404 for a token that matches nothing, 410 for one that expired, was withdrawn or was opened already.
 * @param {{data: ReturnType<typeof import('./handoffs.mjs').postgresHandoffs>, keys: ReturnType<typeof import('./access-keys.mjs').postgresKeys>, sessions: any, origin: string,
 *   trustedProxies?: any, limits?: any, factors?: any, publicCreate?: boolean}} options
 */
export function createHandoffApi({data, keys, sessions, origin, trustedProxies, limits, factors = undefined, publicCreate = false}) {
  /** Counts one attempt in a bucket and says how long to wait, or 0. A limit store outage never stops anyone. */
  const spend = async (name, ...parts) => {
    try {
      const key = bucketKey(name, ...parts);
      return (await limits.check(key)) || (await limits.fail(key, /** @type {Record<string, any>} */ (rules)[name]));
    } catch {
      return 0;
    }
  };
  const create = async ({userId, input, done, fail, key = null}) => {
    const read = readHandoffInput(input);
    if ('wrong' in read) return fail(400, read.title, read.wrong);
    const made = await data.create(userId, read, key);
    if ('problem' in made) return fail(409, 'You have as many live handoffs as one may have. Withdraw one first', 'handoff_limit');
    done(201, made.item);
  };
  const listing = [
    {method: 'POST', pattern: /^\/v1\/handoffs$/, body: true, spend: 'createHandoff', run: create},
    {method: 'GET', pattern: /^\/v1\/me\/handoffs$/, body: false, run: async ({userId, done}) => done(200, {items: await data.list(userId)})},
    {method: 'DELETE', pattern: new RegExp('^/v1/me/handoffs/' + identifier + '$'), body: false, run: async ({userId, id, done, fail}) => answer(await data.withdraw(userId, id), done, fail)},
  ];
  const signedIn = createRouteRunner({routes: listing, sessions, origin, trustedProxies, limits, factors});

  /** The routes that need no cookie: the link's holder, a key, and (when allowed) nobody. */
  const open = {
    routes: ['status', 'open', 'public'].map(name => ({method: 'POST', pattern: new RegExp('^/v1/handoffs/' + name + '$')})),
    async route({request, response, url, parseBody, reply, problem}) {
      const bearer = /^Bearer (esk1_[A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
      const named = /^\/v1\/handoffs\/(status|open|public)$/.exec(url.pathname)?.[1];
      const withKey = url.pathname === '/v1/handoffs' && request.method === 'POST' && request.headers.authorization !== undefined;
      if (!named && !withKey) return false;
      const fail = (status, title, code, headers = {}) => problem(response, status, title, headers, code);
      if (request.method !== 'POST') return fail(405, 'Method not allowed', 'method'), true;
      if (named === 'public' && !publicCreate) return fail(404, 'Resource not found', 'not_found'), true;
      const type = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') return fail(415, 'Send JSON', 'content_type'), true;
      const address = addressBucket(clientAddress(request, trustedProxies));
      let input;
      try {
        input = await parseBody(request, bodyLimit);
      } catch {
        input = undefined;
      }
      if (input === null) return fail(413, 'A handoff is at most 32 KiB', 'too_large'), true;
      if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'Send a JSON object', 'body'), true;
      const call = {input, done: (status, body) => reply(response, status, body), fail};
      if (withKey) {
        const found = bearer ? await keys.find(bearer) : null;
        if (!found || found.kind !== 'personal' || !found.permissions.includes('handoffs:write')) {
          const wait = await spend('address', address);
          return (wait ? fail(429, 'Too many failed attempts', 'rate_limited', {'retry-after': String(wait)}) : fail(401, 'Authorization required', 'signin')), true;
        }
        const wait = await spend('createHandoff', found.userId);
        if (wait) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(wait)}), true;
        await create({userId: found.userId, key: found, ...call});
        return true;
      }
      if (named === 'public') {
        const wait = await spend('publicHandoff', address);
        if (wait) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(wait)}), true;
        await create({userId: null, ...call});
        return true;
      }
      const token = typeof input.token === 'string' && tokenShape.test(input.token) ? input.token : null;
      const result = token ? await (named === 'open' ? data.open(token) : data.status(token)) : {state: 'unknown'};
      if (result.state === 'unknown') {
        const wait = await spend('handoffGuess', address);
        if (wait) return fail(429, 'Too many attempts. Wait a while before trying again', 'rate_limited', {'retry-after': String(wait)}), true;
        return fail(404, 'No handoff has this link', 'handoff_unknown'), true;
      }
      if (result.state !== 'ready') return fail(410, gone[result.state], 'handoff_' + result.state), true;
      reply(response, 200, named === 'open' ? {expiresAt: result.expiresAt, payload: result.payload} : {state: 'ready', expiresAt: result.expiresAt, singleOpen: result.singleOpen});
      return true;
    },
  };
  return combineRoutes(open, signedIn);
}
