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
