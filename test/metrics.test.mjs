import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {metadataMetrics, metricRoute} from '../src/server/metrics.mjs';
import {application} from '../src/server/server.mjs';

test('metrics group routes and omit tenant names, unsupported methods, and URL detail', () => {
  const metrics = metadataMetrics();
  metrics.observe('GET', '/v1/projects/private-name/scans/key-canary', 200, 0.013);
  metrics.observe('GET', '/v1/projects/other/scans', 201, 0.1);
  metrics.observe('UNTRUSTED-METHOD', '/untrusted-path', 404, 1);
  const body = metrics.render();
  assert.match(body, /envsync_http_requests_total\{method="GET",route="scans",status_class="2xx"} 2/);
  assert.match(body, /envsync_http_request_duration_seconds_bucket\{method="GET",route="scans",le="0.025"} 1/);
  assert.match(body, /envsync_http_request_duration_seconds_bucket\{method="GET",route="scans",le="\+Inf"} 2/);
  for (const canary of ['private-name', 'key-canary', 'UNTRUSTED-METHOD', 'untrusted-path']) {
    assert.equal(body.includes(canary), false);
  }
});

test('account routes are grouped by what they do, with every method they use, and never name a session or identity', () => {
  const groups = {
    auth: ['/auth/password', '/auth/register', '/auth/recover', '/auth/logout', '/auth/oidc/continue', '/auth/callback', '/v1/auth/methods', '/v1/me/projects'],
    account: ['/v1/me', '/v1/me/password', '/v1/me/reauth', '/v1/me/identities/link', '/v1/me/identities/aaaabbbbccccdddd'],
    sessions: ['/v1/me/sessions', '/v1/me/sessions/' + 'f'.repeat(64)],
    organizations: ['/v1/organizations', '/v1/organizations/secret-id', '/v1/organizations/secret-id/transfer', '/v1/organizations/secret-id/leave', '/v1/organizations/secret-id/activity'],
    members: ['/v1/organizations/secret-id/members', '/v1/organizations/secret-id/members/user-id'],
    invitations: ['/v1/organizations/secret-id/invitations', '/v1/organizations/secret-id/invitations/secret-invitation'],
    keys: ['/v1/me/keys', '/v1/me/keys/secret-key', '/v1/projects/secret-id/keys', '/v1/projects/secret-id/keys/secret-key', '/v1/organizations/secret-id/members/user-id/service-keys'],
    find: ['/v1/find'],
    variables: ['/v1/projects/secret-id/variables'],
    join: ['/v1/invitations/preview', '/v1/invitations/accept'],
    workspaces: ['/v1/organizations/secret-id/workspaces', '/v1/workspaces/secret-id', '/v1/workspaces/secret-id/members', '/v1/workspaces/secret-id/members/user-id'],
    directory_projects: ['/v1/workspaces/secret-id/projects', '/v1/projects/secret-id', '/v1/projects/secret-id/restriction', '/v1/projects/secret-id/people', '/v1/projects/secret-id/people/user-id', '/v1/projects/secret-id/move', '/v1/projects/secret-id/file-credentials'],
  };
  for (const [route, paths] of Object.entries(groups)) for (const path of paths) assert.equal(metricRoute(path), route, path);
  assert.equal(metricRoute('/v1/me-other'), 'other');
  assert.equal(metricRoute('/v1/me/unknown'), 'other');
  const metrics = metadataMetrics();
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'TRACE']) metrics.observe(method, '/v1/me/sessions/' + 'f'.repeat(64), 200, 0.01);
  const body = metrics.render();
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OTHER']) {
    assert.match(body, new RegExp('envsync_http_requests_total\\{method="' + method + '",route="sessions",status_class="2xx"} 1'));
  }
  assert.equal(body.includes('ffff'), false);
});

test('metrics endpoint is disabled by default and rejects other credentials', async () => {
  const token = 'm'.repeat(32);
  const live = application({projects: new Map(), store: {}, metricsToken: token});
  const disabled = application({projects: new Map(), store: {}});
  const get = (server, url, authorization) => new Promise(resolve => {
    const response = Object.assign(new EventEmitter(), {
      writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
      end(body) { this.emit('finish'); resolve({status: this.statusCode, body, headers: this.headers}); },
    });
    server.emit('request', {method: 'GET', url, headers: {authorization}}, response);
  });
  assert.equal((await get(disabled, '/metrics', 'Bearer ' + token)).status, 404);
  assert.equal((await get(live, '/metrics', 'Bearer ' + 'x'.repeat(32))).status, 401);
  await get(live, '/healthz');
  const result = await get(live, '/metrics', 'Bearer ' + token);
  assert.equal(result.status, 200);
  assert.match(result.headers['content-type'], /^text\/plain/);
  assert.match(result.body, /route="health",status_class="2xx"} 1/);
  assert(!result.body.includes(token));
});

test('deployment requests have their own metric route', () => {
  const metrics = metadataMetrics();
  metrics.observe('POST', '/v1/projects/private-name/deployments', 201, 0.02);
  const body = metrics.render();
  assert.match(body, /envsync_http_requests_total\{method="POST",route="deployments",status_class="2xx"} 1/);
  assert.equal(body.includes('route="other"'), false);
});

test('a failed request logs only its id and route, and returns the id', async t => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  const secret = 'a'.repeat(40);
  const server = application({
    projects: new Map([['billing', {reader: secret, writer: 'w'.repeat(40)}]]),
    store: {async list() { throw new Error('canary-failure-detail'); }},
  });
  const result = await new Promise(resolve => {
    const response = Object.assign(new EventEmitter(), {
      writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
      end(body) { resolve({status: this.statusCode, body, headers: this.headers}); },
    });
    server.emit('request', {method: 'GET', url: '/v1/projects/billing/scans', headers: {authorization: 'Bearer ' + secret}}, response);
  });
  assert.equal(result.status, 500);
  const id = result.headers['x-request-id'];
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(logged, ['EnvSync request failed. id=' + id + ' route=scans']);
  for (const canary of ['canary-failure-detail', 'billing', secret]) {
    assert.equal(logged[0].includes(canary), false);
    assert.equal(result.body.includes(canary), false);
  }
});

test('the dashboard page and every bundle file under /app/ are one route; nothing else is', () => {
  for (const path of ['/', '/app/', '/app/app.js', '/app/app.css', '/app/fonts/x.woff2']) assert.equal(metricRoute(path), 'dashboard', path);
  for (const path of ['/app.js', '/styles.css', '/application']) assert.equal(metricRoute(path), 'other', path);
});

test('the compose smoke test asks for the bundle where the server serves it', async () => {
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(new URL('../scripts/smoke.mjs', import.meta.url), 'utf8');
  assert.match(source, /expect\('\/app\/app\.js', 200\)/);
  assert.doesNotMatch(source, /expect\('\/app\.js'/);
});
