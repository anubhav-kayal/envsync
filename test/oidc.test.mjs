import assert from 'node:assert/strict';
import test from 'node:test';
import {createOIDC} from '../src/server/oidc.mjs';

test('OIDC requires a one-use browser flow and scopes the resulting read session', async () => {
  let nonce;
  const config = {
    origin: 'https://envsync.example.invalid',
    issuer: 'https://login.example.invalid',
    authorizationEndpoint: 'https://login.example.invalid/auth',
    tokenEndpoint: 'https://login.example.invalid/token',
    jwksUri: 'https://login.example.invalid/jwks',
    clientId: 'envsync',
    members: {alice: ['billing', {project: 'other', role: 'maintainer'}]},
  };
  const oidc = createOIDC(config, 'secret', new Map([['billing', {}], ['other', {}]]),
    async (_url, request) => {
      assert.equal(request.body.get('code'), 'authorization-code');
      assert.match(request.body.get('code_verifier'), /^[\w-]{43}$/);
      return Response.json({id_token: 'fixture'});
    },
    async () => ({payload: {sub: 'alice', nonce}}));
  async function route(path, headers = {}, method = 'GET') {
    const response = {writeHead(status, headers) { Object.assign(this, {status, headers}); }, end() {}};
    await oidc.route({method, headers}, response, new URL(path, config.origin));
    return response;
  }

  const start = await route('/auth/login');
  const authorization = new URL(start.headers.location);
  nonce = authorization.searchParams.get('nonce');
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  const state = authorization.searchParams.get('state');
  const cookie = start.headers['set-cookie'][0].split(';')[0];
  const callback = '/auth/callback?code=authorization-code&state=' + state;
  const session = await route(callback, {cookie});
  assert.equal(session.status, 303);
  assert.equal((await route(callback, {cookie})).status, 401);

  const sessionCookie = session.headers['set-cookie'][1].split(';')[0];
  const request = {headers: {cookie: sessionCookie}};
  assert.equal(oidc.canRead(request, 'billing'), true);
  assert.deepEqual(oidc.projects(request), [
    {project: 'billing', role: 'viewer'}, {project: 'other', role: 'maintainer'},
  ]);
  assert.equal(oidc.canRead(request, 'other'), true);
  assert.equal(oidc.canRead(request, 'unassigned'), false);
  assert.equal(oidc.canEditPolicy(request, 'other'), false);
  assert.equal(oidc.canEditPolicy({headers: {...request.headers, origin: 'https://unauthorized.invalid'}}, 'other'), false);
  const sameOrigin = {headers: {...request.headers, origin: config.origin}};
  assert.equal(oidc.canEditPolicy(sameOrigin, 'billing'), false);
  assert.equal(oidc.canEditPolicy(sameOrigin, 'other'), true);
  assert.equal(oidc.subject(request), 'alice');
  assert.equal(oidc.canViewActivity(request, 'billing'), false, 'a viewer cannot read activity');
  assert.equal(oidc.canViewActivity(request, 'other'), true);
  assert.equal(oidc.canViewActivity(request, 'unassigned'), false);
  assert.equal(oidc.subject({headers: {}}), null);
  await route('/auth/logout', {...request.headers, origin: config.origin}, 'POST');
  assert.equal(oidc.canRead(request, 'billing'), false);
  assert.equal(oidc.projects(request), null);
  assert.equal(oidc.subject(request), null);
  assert.equal(oidc.canViewActivity(request, 'other'), false);
});

const baseConfig = {
  origin: 'https://envsync.example.invalid',
  issuer: 'https://login.example.invalid',
  authorizationEndpoint: 'https://login.example.invalid/auth',
  tokenEndpoint: 'https://login.example.invalid/token',
  jwksUri: 'https://login.example.invalid/jwks',
  clientId: 'envsync',
};

function started(oidc) {
  const response = {writeHead(status, headers) { Object.assign(this, {status, headers}); }, end() {}};
  return oidc.route({method: 'GET', headers: {}}, response, new URL('/auth/login', baseConfig.origin)).then(() => response);
}

test('today\'s mode asks only for openid and still requires members', async () => {
  const oidc = createOIDC({...baseConfig, members: {}}, 'secret', new Map());
  assert.equal(new URL((await started(oidc)).headers.location).searchParams.get('scope'), 'openid');
  assert.throws(() => createOIDC(baseConfig, 'secret', new Map()));
  assert.throws(() => createOIDC({...baseConfig, members: {alice: ['missing']}}, 'secret', new Map([['billing', {}]])), /Invalid project membership/);
});

test('accounts mode asks for email and profile, and members may be left out', async () => {
  const oidc = createOIDC(baseConfig, 'secret', new Map(), undefined, undefined, {accounts: true});
  assert.equal(new URL((await started(oidc)).headers.location).searchParams.get('scope'), 'openid email profile');
  assert.equal(oidc.projects({headers: {}}), null);
});

test('existing OIDC memberships still open their projects in accounts mode, and an unknown project grants nothing', async () => {
  const warnings = [];
  const config = {...baseConfig, members: {alice: ['billing', 'gone', {project: 'ghost', role: 'maintainer'}, {project: 'other', role: 'maintainer'}]}};
  let nonce;
  const oidc = createOIDC(config, 'secret', new Map([['billing', {}], ['other', {}]]),
    async () => Response.json({id_token: 'fixture'}), async () => ({payload: {sub: 'alice', nonce}}),
    {accounts: true, warn: message => warnings.push(message)});
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /"gone".*grants nothing/);
  assert.ok(!warnings.join('').includes('alice'), 'the subject is not printed');
  const route = async (path, headers = {}) => {
    const response = {writeHead(status, header) { Object.assign(this, {status, headers: header}); }, end() {}};
    await oidc.route({method: 'GET', headers}, response, new URL(path, config.origin));
    return response;
  };
  const start = await route('/auth/login');
  const authorization = new URL(start.headers.location);
  nonce = authorization.searchParams.get('nonce');
  const session = await route('/auth/callback?code=c&state=' + authorization.searchParams.get('state'), {cookie: start.headers['set-cookie'][0].split(';')[0]});
  assert.equal(session.status, 303);
  const request = {headers: {cookie: session.headers['set-cookie'][1].split(';')[0], origin: config.origin}};
  assert.deepEqual(oidc.projects(request), [{project: 'billing', role: 'viewer'}, {project: 'other', role: 'maintainer'}]);
  assert.equal(oidc.canRead(request, 'billing'), true);
  assert.equal(oidc.canRead(request, 'gone'), false);
  assert.equal(oidc.canRead(request, 'ghost'), false);
  assert.equal(oidc.canEditPolicy(request, 'other'), true);
  oidc.endSession(request);
  assert.equal(oidc.projects(request), null);
});

test('an invalid role is still an error in accounts mode', () => {
  assert.throws(() => createOIDC({...baseConfig, members: {alice: [{project: 'billing', role: 'owner'}]}}, 'secret',
    new Map([['billing', {}]]), undefined, undefined, {accounts: true}), /Invalid project membership/);
  assert.throws(() => createOIDC({...baseConfig, members: {alice: 'billing'}}, 'secret', new Map(), undefined, undefined, {accounts: true}), /Invalid project memberships/);
});
