import {postgresKeys} from '../../src/server/access-keys.mjs';
import {createAccounts, liveSubjects, postgresPeople} from '../../src/server/accounts.mjs';
import {parseTrustedProxies} from '../../src/server/client-address.mjs';
import {postgresDirectory} from '../../src/server/directory.mjs';
import {createOIDC} from '../../src/server/oidc.mjs';
import {createPasswordHasher} from '../../src/server/passwords.mjs';
import {application} from '../../src/server/server.mjs';
import {postgresSessions} from '../../src/server/sessions.mjs';
import {createSignedInApi} from '../../src/server/signed-in-api.mjs';

export const origin = 'https://envsync.example.test';
export const strong = 'correct horse battery';
const config = {
  origin, issuer: 'https://login.example.test', authorizationEndpoint: 'https://login.example.test/auth',
  tokenEndpoint: 'https://login.example.test/token', jwksUri: 'https://login.example.test/jwks', clientId: 'envsync',
  members: {'listed-subject': [{project: 'billing', role: 'viewer'}], 'maintainer-subject': [{project: 'billing', role: 'maintainer'}]},
};
const running = [];

/** Stops every server `boot` started. */
export async function stopAll() {
  for (const server of running.splice(0)) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

/**
 * A server whose provider answers with whatever `app.claims` holds, so no network is involved. Cookies are
 * kept in `app.jar`; `app.send(method, path, body, headers)` makes a change with the right origin.
 * @param {{signup?: 'invite' | 'open', afterVerify?: () => Promise<void>, factors?: any, projects?: Map<string, {reader?: string, writer?: string}>, vault?: any, metricsToken?: string, publicHandoff?: boolean}} [options] */
export async function boot(store, options = {}) {
  const signup = options.signup ?? 'open';
  /** @type {any} */
  const app = {claims: {}, nonce: ''};
  let accounts;
  const people = postgresPeople(store);
  const sessions = postgresSessions(store);
  const real = createPasswordHasher();
  // `afterVerify` runs once a password has been checked, to put a change between the check and the session.
  const hasher = {...real, verify: async (password, stored) => {
    const good = await real.verify(password, stored);
    await options.afterVerify?.();
    return good;
  }};
  const oidc = createOIDC(config, 'secret', new Map([['billing', {}]]),
    async () => Response.json({id_token: 'fixture'}), /** @type {any} */ (async () => ({payload: {...app.claims, nonce: app.nonce}})),
    {accounts: true, subjects: liveSubjects(sessions, people, config.issuer), onSignIn: (claims, request, flow) => accounts.oidcSignIn(claims, request, flow)});
  const trustedProxies = parseTrustedProxies('none');
  accounts = createAccounts({
    people, sessions, hasher, limits: store.limits, factors: options.factors,
    origin, trustedProxies, signup, onSignOut: request => oidc.endSession(request), listed: subject => oidc.listed(subject), oidc,
  });
  const server = application({metricsToken: options.metricsToken, projects: options.projects ?? new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]]), store, oidc, accounts, limits: store.limits, trustedProxies, directory: postgresDirectory(store), keys: postgresKeys(store), vault: options.vault,
    organizations: createSignedInApi({store, sessions, origin, trustedProxies, factors: options.factors, people, stored: options.vault?.environments.stored, publicHandoff: options.publicHandoff})});
  running.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  app.base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  app.jar = new Map();
  const remember = response => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...value] = pair.split('=');
      if (/Max-Age=0/i.test(line) || !value.join('=')) app.jar.delete(name);
      else app.jar.set(name, value.join('='));
    }
    return response;
  };
  const cookies = () => [...app.jar].map(([name, value]) => name + '=' + value).join('; ');
  app.get = async path => remember(await fetch(app.base + path, {redirect: 'manual', headers: {cookie: cookies()}}));
  app.send = async (method, path, body, extra = {}) => remember(await fetch(app.base + path, {
    method, redirect: 'manual', headers: {origin, ...(body === undefined ? {} : {'content-type': 'application/json'}), cookie: cookies(), ...extra},
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  app.post = (path, body, extra = {}) => app.send('POST', path, body, extra);
  /** A whole provider round trip with these claims; returns the callback response. `path` is where it starts. */
  app.signInWith = async (claims, path = '/auth/login') => {
    const start = await app.get(path);
    const location = new URL(start.headers.get('location'));
    app.nonce = location.searchParams.get('nonce');
    app.claims = claims;
    return app.get('/auth/callback?code=c&state=' + location.searchParams.get('state'));
  };
  return app;
}
