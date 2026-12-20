import {createHash, randomBytes} from 'node:crypto';
import {createRemoteJWKSet, jwtVerify} from 'jose';
import {returnRoute} from './sessions.mjs';

const cookieName = '__Host-envsync';
const flowCookie = '__Host-envsync-flow';
const random = () => randomBytes(32).toString('base64url');

function https(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error();
  return url;
}

function cookie(request, name) {
  const match = (request.headers.cookie ?? '').split(';').map(value => value.trim())
    .find(value => value.startsWith(name + '='));
  return match?.slice(name.length + 1);
}

function setCookie(name, value, seconds) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;
}

function redirect(response, location, cookies) {
  response.writeHead(303, {'location': location, 'set-cookie': cookies, 'cache-control': 'no-store'});
  response.end();
}

/**
 * `accounts` is true in accounts mode, where the provider is asked for the person's email and name too,
 * `members` may be left out of the configuration, and an entry for a project this server does not know
 * grants nothing and is reported through `warn` (a project name only, never a subject). In today's mode
 * the scope is `openid`, `members` is required and an unknown project stops startup, as before.
 * `onSignIn` (accounts mode) decides what a verified sign-in means: it receives the provider's claims, the
 * request and, when the flow was started to link an identity, `{link: userId}`. It answers where to send the
 * browser, any cookies to set, and the session token when one was started, which also keys the in-memory
 * session that opens the projects `oidc.json` lists for that subject. Without it, accounts mode behaves
 * as today's mode does: only listed subjects sign in, with an in-memory session.
 * A flow can also carry a `returnTo` dashboard route (a validated fragment such as "#/projects/billing") and an
 * `invitation` digest, kept with the flow on the server and handed to `onSignIn`, never put in the provider's address.
 * `subjects` (accounts mode) answers which provider subjects the person behind a request's live database
 * session has linked for this issuer, or an empty list without a live session. When it is given, project
 * access comes only from those subjects and only after `refresh(request)` has asked it, so ending a session,
 * expiring it or removing the identity ends the access at once. The in-memory session is not used then.
 * @param {{accounts?: boolean, warn?: (message: string) => void,
 *   subjects?: (request: object) => Promise<string[]>,
 *   onSignIn?: (claims: {issuer: string, subject: string, email?: unknown, emailVerified: boolean, name?: unknown},
 *     request: object, flow: {link?: string, returnTo?: string, invitation?: string}) => Promise<{location: string, cookies?: string[], token?: string}>}} [options]
 */
export function createOIDC(config, clientSecret, projects, request = fetch, verify = jwtVerify, options = {}) {
  const {accounts = false, warn = console.warn, onSignIn = undefined, subjects = undefined} = options;
  https(config.issuer);
  const authorization = https(config.authorizationEndpoint);
  const tokenEndpoint = https(config.tokenEndpoint);
  const jwks = createRemoteJWKSet(https(config.jwksUri));
  const origin = https(config.origin);
  if (!config.clientId || !clientSecret || origin.href !== origin.origin + '/') throw new Error();
  const callback = new URL('/auth/callback', origin).href;
  const members = new Map();
  for (const [subject, entries] of Object.entries(accounts ? config.members ?? {} : config.members)) {
    if (!subject || !Array.isArray(entries)) throw new Error('Invalid project memberships.');
    const roles = new Map();
    for (const entry of entries) {
      const project = typeof entry === 'string' ? entry : entry?.project;
      const role = typeof entry === 'string' ? 'viewer' : entry?.role;
      if (accounts && typeof project === 'string' && !projects.has(project) && ['viewer', 'maintainer'].includes(role)) {
        warn('EnvSync: oidc.json lists project ' + JSON.stringify(project.slice(0, 100)) + ', which does not exist here. It grants nothing.');
        continue;
      }
      if (!projects.has(project) || !['viewer', 'maintainer'].includes(role) || roles.has(project)) {
        throw new Error('Invalid project membership.');
      }
      roles.set(project, role);
    }
    members.set(subject, roles);
  }

  const flows = new Map();
  const sessions = new Map();

  function save(map, key, value, duration) {
    const now = Date.now();
    for (const [id, entry] of map) {
      if (entry.expires <= now) map.delete(id);
    }
    if (map.size >= 10000) throw new Error();
    map.set(key, {...value, expires: now + duration * 1000});
  }

  /** The subjects that `refresh` resolved for each request, when project access follows the database session. */
  const resolved = new WeakMap();

  /** The projects `oidc.json` lists for those subjects, the higher role winning. Null when none is listed. */
  function merged(list) {
    let roles = null;
    for (const subject of list) {
      for (const [project, role] of members.get(subject) ?? []) {
        roles ??= new Map();
        if (roles.get(project) !== 'maintainer') roles.set(project, role);
      }
    }
    return roles;
  }

  function memberships(request) {
    if (subjects) return merged(resolved.get(request) ?? []);
    const session = sessions.get(cookie(request, cookieName));
    if (!session || session.expires <= Date.now()) return null;
    return members.get(session.subject);
  }

  /** Starts an authorization request: the flow is remembered for five minutes and bound to its browser by a cookie. */
  function begin(link, extra = {}) {
    const id = random();
    const state = random();
    const nonce = random();
    const verifier = random();
    save(flows, id, {state, nonce, verifier, link, ...extra}, 300);
    const location = new URL(authorization);
    for (const [key, value] of Object.entries({
      response_type: 'code', client_id: config.clientId, scope: accounts ? 'openid email profile' : 'openid',
      redirect_uri: callback, state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })) location.searchParams.set(key, value);
    return {location: location.href, cookie: setCookie(flowCookie, id, 300)};
  }

  return {
    /** The issuer, as recorded with each identity. */
    issuer: config.issuer,

    /** Whether `oidc.json` lists this subject. Listing is an operator's grant, so it may also open an account. */
    listed: subject => members.has(subject),

    /** Starts a flow whose result is added to an account that is already signed in. Returns the provider address and the flow cookie. */
    startLink: userId => begin(userId),

    /** Starts a sign-in that comes back to a dashboard page, or uses an invitation (a digest), once the provider has answered. Either may be absent. */
    startSignIn: ({returnTo = null, invitation = null} = {}) => begin(undefined, {returnTo: returnRoute(returnTo) ?? undefined, invitation: invitation ?? undefined}),

    /** Looks up the person's live session and linked identities; call before asking about access, once per request. */
    async refresh(req) {
      if (subjects) resolved.set(req, await subjects(req));
    },

    canRead(req, project) {
      return Boolean(memberships(req)?.has(project));
    },

    canEditPolicy(req, project) {
      return req.headers.origin === origin.origin && memberships(req)?.get(project) === 'maintainer';
    },

    /** The signed-in subject, for activity records; null without a live session. */
    subject(req) {
      if (subjects) return (resolved.get(req) ?? []).find(subject => members.has(subject)) ?? null;
      const session = sessions.get(cookie(req, cookieName));
      return session && session.expires > Date.now() ? session.subject : null;
    },

    /** Forgets the in-memory session a request carries; used when another sign-out route handles the request. */
    endSession(req) {
      sessions.delete(cookie(req, cookieName));
    },

    /** Project activity is for maintainers; reading it changes nothing, so no origin check. */
    canViewActivity(req, project) {
      return memberships(req)?.get(project) === 'maintainer';
    },

    projects(req) {
      const roles = memberships(req);
      if (!roles) return null;
      return [...roles].map(([project, role]) => ({project, role}));
    },

    async route(req, res, url) {
      if (req.method === 'GET' && url.pathname === '/auth/login') {
        // A malformed return is ignored, never an error: signing in matters more than where it ends.
        const started = begin(undefined, {returnTo: returnRoute(url.searchParams.get('return')) ?? undefined});
        redirect(res, started.location, [started.cookie]);
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/auth/callback') {
        const flowId = cookie(req, flowCookie);
        const flow = flows.get(flowId);
        flows.delete(flowId);
        const code = url.searchParams.get('code');
        try {
          if (!flow || flow.expires <= Date.now() || flow.state !== url.searchParams.get('state') || !code) throw new Error();
          const response = await request(tokenEndpoint, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            body: new URLSearchParams({
              grant_type: 'authorization_code', code, redirect_uri: callback,
              code_verifier: flow.verifier, client_id: config.clientId, client_secret: clientSecret,
            }),
          });
          if (!response.ok) throw new Error();
          const {id_token: idToken} = await response.json();
          const {payload} = await verify(idToken, jwks, {
            issuer: config.issuer, audience: config.clientId, maxTokenAge: '5m',
            requiredClaims: ['sub', 'exp', 'nonce'],
            algorithms: ['RS256', 'ES256'],
          });
          const decides = accounts && onSignIn;
          if (payload.nonce !== flow.nonce || (!decides && !members.has(payload.sub))) throw new Error();
          if ((Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)
            || (payload.azp !== undefined && payload.azp !== config.clientId)) throw new Error();
          if (decides) {
            const result = await onSignIn({
              issuer: config.issuer, subject: payload.sub, email: payload.email,
              emailVerified: payload.email_verified === true, name: payload.name,
            }, req, {link: flow.link, ...flow.returnTo ? {returnTo: flow.returnTo} : {}, ...flow.invitation ? {invitation: flow.invitation} : {}});
            if (result.token) {
              sessions.delete(cookie(req, cookieName));
              if (!subjects && members.has(payload.sub)) save(sessions, result.token, {subject: payload.sub}, 12 * 3600);
            }
            redirect(res, result.location, [setCookie(flowCookie, '', 0), ...(result.cookies ?? [])]);
            return true;
          }
          sessions.delete(cookie(req, cookieName));
          const id = random();
          save(sessions, id, {subject: payload.sub}, 3600);
          redirect(res, '/', [setCookie(flowCookie, '', 0), setCookie(cookieName, id, 3600)]);
        } catch {
          res.writeHead(401, {'cache-control': 'no-store', 'set-cookie': setCookie(flowCookie, '', 0)});
          res.end('Sign-in failed.');
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/auth/logout' && req.headers.origin === origin.origin) {
        sessions.delete(cookie(req, cookieName));
        redirect(res, '/', [setCookie(cookieName, '', 0)]);
        return true;
      }
      return false;
    },
  };
}
