import {createHash, randomBytes} from 'node:crypto';
import {createRemoteJWKSet, jwtVerify} from 'jose';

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

export function createOIDC(config, clientSecret, projects, request = fetch, verify = jwtVerify) {
  const issuer = https(config.issuer);
  const authorization = https(config.authorizationEndpoint);
  const tokenEndpoint = https(config.tokenEndpoint);
  const jwks = createRemoteJWKSet(https(config.jwksUri));
  const origin = https(config.origin);
  if (!config.clientId || !clientSecret || origin.href !== origin.origin + '/') throw new Error();
  const callback = new URL('/auth/callback', origin).href;
  const members = new Map(Object.entries(config.members));
  for (const entries of members.values()) {
    if (!Array.isArray(entries) || entries.some(project => !projects.has(project))) throw new Error();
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

  return {
    canRead(req, project) {
      const session = sessions.get(cookie(req, cookieName));
      return Boolean(session && session.expires > Date.now() && members.get(session.subject)?.includes(project));
    },

    async route(req, res, url) {
      if (req.method === 'GET' && url.pathname === '/auth/login') {
        const id = random();
        const state = random();
        const nonce = random();
        const verifier = random();
        save(flows, id, {state, nonce, verifier}, 300);
        const location = new URL(authorization);
        for (const [key, value] of Object.entries({
          response_type: 'code', client_id: config.clientId, scope: 'openid',
          redirect_uri: callback, state, nonce, code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        })) location.searchParams.set(key, value);
        redirect(res, location.href, [setCookie(flowCookie, id, 300)]);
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
          if (payload.nonce !== flow.nonce || !members.has(payload.sub)) throw new Error();
          if ((Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)
            || (payload.azp !== undefined && payload.azp !== config.clientId)) throw new Error();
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
