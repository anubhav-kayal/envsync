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

function withHook(onSignIn, claims = {}) {
  let nonce;
  const config = {...baseConfig, members: {listed: ['billing']}};
  const oidc = createOIDC(config, 'secret', new Map([['billing', {}]]),
    async () => Response.json({id_token: 'fixture'}), async () => ({payload: {nonce, ...claims}}),
    {accounts: true, onSignIn});
  const run = async (path, headers = {}) => {
    const response = {writeHead(status, header) { Object.assign(this, {status, headers: header}); }, end() {}};
    await oidc.route({method: 'GET', headers}, response, new URL(path, config.origin));
    return response;
  };
  const callback = async started => {
    const authorization = new URL(started.location ?? started.headers.location);
    nonce = authorization.searchParams.get('nonce');
    const cookie = (started.cookie ?? started.headers['set-cookie'][0]).split(';')[0];
    return run('/auth/callback?code=c&state=' + authorization.searchParams.get('state'), {cookie});
  };
  return {oidc, run, callback};
}

test('in accounts mode the sign-in hook decides, and receives the provider claims', async () => {
  const seen = [];
  const {oidc, run, callback} = withHook(async (claims, _request, flow) => {
    seen.push([claims, flow]);
    return {location: '/?sign-in=choose', cookies: ['__Host-envsync-signin=abc; Path=/']};
  }, {sub: 'stranger', iss: 'x', email: 'a@example.test', email_verified: true, name: 'A'});
  const response = await callback(await run('/auth/login'));
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, '/?sign-in=choose');
  assert.deepEqual(response.headers['set-cookie'].slice(1), ['__Host-envsync-signin=abc; Path=/']);
  assert.deepEqual(seen, [[{issuer: baseConfig.issuer, subject: 'stranger', email: 'a@example.test', emailVerified: true, name: 'A'}, {link: undefined}]]);
  assert.equal(oidc.listed('listed'), true);
  assert.equal(oidc.listed('stranger'), false);
  assert.equal(oidc.issuer, baseConfig.issuer);
});

test('an unverified email claim is passed on as unverified', async () => {
  const seen = [];
  const {run, callback} = withHook(async claims => { seen.push(claims.emailVerified); return {location: '/'}; },
    {sub: 's', email: 'a@example.test', email_verified: 'true'});
  await callback(await run('/auth/login'));
  assert.deepEqual(seen, [false], 'only a real boolean true counts');
});

test('a started link flow reaches the hook with its account, and does not replace the session', async () => {
  const seen = [];
  const {oidc, callback} = withHook(async (_claims, _request, flow) => { seen.push(flow.link); return {location: '/?link=done'}; }, {sub: 's'});
  const started = oidc.startLink('user-1');
  assert.equal(new URL(started.location).searchParams.get('scope'), 'openid email profile');
  const response = await callback(started);
  assert.equal(response.headers.location, '/?link=done');
  assert.deepEqual(seen, ['user-1']);
});

test('the session token the hook returns keys the in-memory session only for a listed subject', async () => {
  for (const [subject, opens] of [['listed', true], ['stranger', false]]) {
    const {oidc, run, callback} = withHook(async () => ({location: '/', token: 'token-' + subject, cookies: []}), {sub: subject});
    await callback(await run('/auth/login'));
    assert.equal(oidc.canRead({headers: {cookie: '__Host-envsync=token-' + subject}}, 'billing'), opens);
  }
});

test('a flow remembers the dashboard page it was asked to come back to, and ignores anything else', async () => {
  const seen = [];
  const {run, callback} = withHook(async (_claims, _request, flow) => { seen.push(flow); return {location: '/'}; }, {sub: 's', email: 'a@example.test', email_verified: true});
  const wanted = ['#/projects/billing', '#/', '#/account/sessions.v2-x'];
  for (const route of wanted) await callback(await run('/auth/login?return=' + encodeURIComponent(route)));
  const refused = ['/projects/billing', '//example.invalid', 'https://example.invalid/', '#/a b', '#/a?b=1', '#/' + 'a'.repeat(200), 'javascript:alert(1)', '#/..%5Cx', ''];
  for (const route of refused) await callback(await run('/auth/login?return=' + encodeURIComponent(route)));
  await callback(await run('/auth/login?return=%23%2Fone&return=%23%2Ftwo'));
  assert.deepEqual(seen.slice(0, 3).map(flow => flow.returnTo), wanted);
  assert.deepEqual(seen.slice(3, 12).map(flow => Object.keys(flow)), refused.map(() => ['link']), 'nothing else is remembered');
  assert.equal(seen[12].returnTo, '#/one', 'the first value is the one read');
});

test('the return page is never part of the address sent to the provider, and starting a sign-in from a script also keeps it', async () => {
  const {oidc} = withHook(async () => ({location: '/'}));
  const started = oidc.startSignIn({returnTo: '#/projects/billing'});
  assert.equal(started.location.includes('projects'), false);
  assert.equal(started.location.includes('return'), false);
  assert.match(started.cookie, /^__Host-envsync-flow=[\w-]+; .*HttpOnly/);
});

test('an invitation digest started with the flow reaches the hook, and is not in the provider address', async () => {
  const seen = [];
  const {oidc, callback} = withHook(async (_claims, _request, flow) => { seen.push(flow); return {location: '/'}; }, {sub: 's', email: 'a@example.test', email_verified: true});
  const started = oidc.startSignIn({invitation: 'abc123digest', returnTo: '#/people'});
  assert.equal(started.location.includes('abc123'), false);
  await callback(started);
  assert.deepEqual(seen, [{link: undefined, returnTo: '#/people', invitation: 'abc123digest'}]);
  const bare = withHook(async (_claims, _request, flow) => { seen.push(flow); return {location: '/'}; }, {sub: 's'});
  await bare.callback(bare.oidc.startSignIn());
  assert.deepEqual(seen[1], {link: undefined}, 'nothing is added when nothing was asked');
});
