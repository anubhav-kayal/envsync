import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {metricRoute} from '../src/server/metrics.mjs';

/** Every path and method of the document, found by indentation: no YAML parser is needed. */
function operations() {
  const found = new Map();
  let path = null;
  let inPaths = false;
  for (const line of readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (/^\S/.test(line)) inPaths = line.startsWith('paths:');
    if (!inPaths) continue;
    const route = /^ {2}(\/\S*):$/.exec(line);
    if (route) { path = route[1]; found.set(path, {}); continue; }
    const method = /^ {4}(get|post|put|patch|delete):$/.exec(line);
    if (method && path) found.get(path)[method[1]] = true;
  }
  return found;
}

const accountRoutes = [
  'GET /v1/auth/methods',
  'POST /auth/password', 'POST /auth/second', 'POST /auth/second/passkey', 'GET /v1/auth/second', 'POST /auth/register', 'POST /auth/recover', 'POST /auth/logout',
  'GET /auth/login', 'GET /auth/callback', 'POST /auth/oidc/start', 'GET /v1/auth/oidc/pending', 'POST /auth/oidc/continue', 'POST /auth/oidc/link',
  'GET /v1/me', 'PATCH /v1/me', 'PUT /v1/me/password', 'POST /v1/me/password', 'POST /v1/me/reauth',
  'GET /v1/me/security', 'GET /v1/me/sessions', 'DELETE /v1/me/sessions', 'DELETE /v1/me/sessions/{id}',
  'POST /v1/me/identities/link', 'DELETE /v1/me/identities/{id}',
];

test('every account route and method is described, and nothing undeclared sits beside them', () => {
  const documented = operations();
  for (const route of accountRoutes) {
    const [method, path] = route.split(' ');
    assert.ok(documented.get(path)?.[method.toLowerCase()], route + ' is missing from docs/openapi.yaml');
  }
  const listed = new Set(accountRoutes);
  for (const [path, methods] of documented) {
    if (!/^\/(auth|v1\/me|v1\/auth)\b/.test(path) || path === '/v1/me/projects' || path === '/v1/me/project-people' || path.startsWith('/v1/me/keys') || path.startsWith('/v1/me/handoffs') || path.startsWith('/v1/me/factors') || path.startsWith('/v1/me/verify')) continue;
    for (const method of Object.keys(methods)) assert.ok(listed.has(method.toUpperCase() + ' ' + path), method + ' ' + path + ' is documented but not a known account route');
  }
});

test('every documented account path is grouped by metrics, never left as other', () => {
  for (const route of accountRoutes) {
    const path = route.split(' ')[1].replace('{id}', 'abcdef0123456789');
    assert.notEqual(metricRoute(path), 'other', path);
  }
});

test('the document names the cookie scheme, the origin header and the problem shape the account routes use', () => {
  const text = readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  for (const name of ['browserSession:', 'Origin:', 'Problem:', 'SignInRequired:', 'Account:']) assert.ok(text.includes('\n    ' + name), name);
  for (const reference of text.matchAll(/'#\/components\/(\w+)\/(\w+)'/g)) {
    assert.ok(text.includes('\n  ' + reference[1] + ':') && text.includes('\n    ' + reference[2] + ':'), reference[0] + ' is not defined');
  }
});

test('the access key, file-credential and removal routes are described, with the answers a caller can get', () => {
  const documented = operations();
  for (const route of ['GET /v1/me/keys', 'POST /v1/me/keys', 'DELETE /v1/me/keys/{key}', 'GET /v1/projects/{project}/keys', 'POST /v1/projects/{project}/keys',
    'DELETE /v1/projects/{project}/keys/{key}', 'PUT /v1/projects/{project}/file-credentials', 'GET /v1/organizations/{organization}/members/{user}/service-keys', 'GET /v1/projects/{project}/variables', 'GET /v1/find', 'POST /v1/organizations/{organization}/members/{user}/reset-factors']) {
    const [method, path] = route.split(' ');
    assert.ok(documented.get(path)?.[method.toLowerCase()], route + ' is missing from docs/openapi.yaml');
  }
});

test('the second-factor routes are described', () => {
  const documented = operations();
  for (const route of ['GET /v1/me/factors', 'POST /v1/me/factors/authenticator', 'DELETE /v1/me/factors/authenticator', 'POST /v1/me/factors/authenticator/confirm', 'POST /v1/me/factors/recovery', 'POST /v1/me/verify', 'DELETE /v1/me/verify', 'POST /v1/me/verify/passkey',
    'POST /v1/me/factors/passkeys/options', 'POST /v1/me/factors/passkeys', 'DELETE /v1/me/factors/passkeys/{passkey}']) {
    const [method, path] = route.split(' ');
    assert.ok(documented.get(path)?.[method.toLowerCase()], route + ' is missing from docs/openapi.yaml');
  }
});

test('the older project routes say they can answer 403 and 404, and creation routes say they can answer 429', () => {
  const text = readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  for (const path of ['scans', 'scans/{id}', 'scans/{id}/graph', 'inventory-snapshots', 'inventory-snapshots/{id}', 'audit-events', 'activity', 'variables', 'policy']) {
    const start = text.indexOf('\n  /v1/projects/{project}/' + path + ':\n');
    assert.ok(start > 0, path);
    const block = text.slice(start + 1, text.indexOf('\n  /', start + 5));
    assert.match(block, /'403':\s+\$ref: '#\/components\/responses\/ProjectForbidden'/, path + ' 403');
    assert.match(block, /'404':\s+\$ref: '#\/components\/responses\/NotFound'/, path + ' 404');
  }
  for (const path of ['/v1/organizations', '/v1/organizations/{organization}/workspaces', '/v1/workspaces/{workspace}/projects', '/v1/organizations/{organization}/invitations', '/v1/me/keys', '/v1/projects/{project}/keys']) {
    const start = text.indexOf('\n  ' + path + ':\n');
    assert.match(text.slice(start, text.indexOf('\n  /', start + 5)), /'429': \{\$ref: '#\/components\/responses\/CreationLimited'\}/, path);
  }
});
