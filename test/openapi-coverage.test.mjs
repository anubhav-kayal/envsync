import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createRouteRunner} from '../src/server/api-routes.mjs';
import {createSignedInApi} from '../src/server/signed-in-api.mjs';
import {application} from '../src/server/server.mjs';
import {handRoutedRoutes, operationalRoutes, projectRoutes} from '../src/server/route-table.mjs';

const text = readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** "METHOD /path" with every {name} as a star, so the document's names and the router's captures meet. */
const shape = (method, path) => method.toUpperCase() + ' ' + path.replaceAll(/\{[^}]+\}/g, '*');

function documented() {
  const found = new Set();
  let path = null;
  let inPaths = false;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) inPaths = line.startsWith('paths:');
    if (!inPaths) continue;
    const route = /^ {2}(\/\S*):$/.exec(line);
    if (route) { path = route[1]; continue; }
    const method = /^ {4}(get|post|put|patch|delete):$/.exec(line);
    if (method && path) found.add(shape(method[1], path));
  }
  return found;
}

/** The routes the signed-in router really holds, read from it: a route added there appears here without anyone listing it. */
function servedByRunners() {
  const limits = {check: async () => 0, fail: async () => 0};
  const api = createSignedInApi({store: {limits, within: async () => { throw new Error('unused'); }}, sessions: {}, origin: 'https://envsync.example.test',
    trustedProxies: {trusts: () => false}, factors: {}, people: {}, publicHandoff: true});
  assert.ok(api.routes.length > 50, 'the router lists its routes');
  return api.routes.map(({method, pattern}) => shape(method, pattern.source.replace(/^\^|\$$/g, '').replaceAll('\\/', '/').replace(/\((?!\?)[^()]*\)/g, '*')));
}

test('every route the server serves is described in docs/openapi.yaml', () => {
  const served = [...servedByRunners(), ...[...handRoutedRoutes, ...projectRoutes].map(route => shape(...route.split(' ')))];
  const known = documented();
  const missing = [...new Set(served)].filter(route => !known.has(route));
  assert.deepEqual(missing, [], 'these routes are served but not described');
});

test('every described route is served, so the document promises nothing the server lacks', () => {
  const served = new Set([...servedByRunners(), ...[...handRoutedRoutes, ...projectRoutes].map(route => shape(...route.split(' ')))]);
  const extra = [...documented()].filter(route => !served.has(route));
  assert.deepEqual(extra, [], 'these routes are described but not served');
});

test('the operations endpoints are described in the observability guide', () => {
  const guide = readFileSync(new URL('../docs/observability.md', import.meta.url), 'utf8');
  for (const route of operationalRoutes) assert.ok(guide.includes(route.split(' ')[1]), route);
});

test('the project routes in the table are real: each answers the credential question, and a made-up neighbour is not found', async () => {
  const server = application({projects: new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]]), store: {}, vault: /** @type {any} */ ({})});
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    for (const route of projectRoutes) {
      const [method, path] = route.split(' ');
      const response = await fetch(base + path.replace('{project}', 'billing').replace('{environment}', 'production').replace('{id}', '24a5fb33-3666-4d73-8dd1-81f5e46e30e8'), {method});
      assert.notEqual(response.status, 404, route + ' is in the table but the server does not route it');
      assert.notEqual(response.status, 405, route);
    }
    assert.equal((await fetch(base + '/v1/projects/billing/not-a-route')).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('a route added to a runner appears in the served list, so an undocumented one fails the first test', () => {
  const runner = createRouteRunner({routes: [{method: 'GET', pattern: /^\/v1\/made-up\/([\w.-]{1,100})$/, body: false, run: async () => {}}], sessions: {}, origin: 'https://envsync.example.test'});
  assert.deepEqual(runner.routes.map(route => route.method + ' ' + route.pattern.test('/v1/made-up/x')), ['GET true']);
  assert.equal(documented().has('GET /v1/made-up/*'), false);
});

test('a path a hand router mentions is in the route table, so a hand-routed route cannot be added without being listed', () => {
  const listed = [...handRoutedRoutes, ...projectRoutes].map(route => route.split(' ')[1].replaceAll(/\{[^}]+\}/g, ':id'));
  const runners = servedByRunners().map(route => route.split(' ')[1]);
  const unlisted = [];
  for (const file of ['accounts.mjs', 'oidc.mjs', 'invitation-join.mjs', 'server.mjs']) {
    const code = readFileSync(new URL('../src/server/' + file, import.meta.url), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    for (const [, path] of code.matchAll(/'(\/(?:v1|auth)\/[^'\s]*)'/g)) {
      const known = listed.some(item => item === path || item.startsWith(path)) || runners.some(item => item.replaceAll('*', ':id') === path);
      if (!known) unlisted.push(file + ' ' + path);
    }
  }
  assert.deepEqual(unlisted, [], 'these paths are handled by hand but are not in src/server/route-table.mjs');
});

test('a regular expression a hand router matches paths with is for a route in the table, so a pattern-matched route cannot be added unlisted', () => {
  const sample = route => route.split(' ')[1].replace('{project}', 'billing').replace('{environment}', 'production').replaceAll('{id}', '24a5fb33-3666-4d73-8dd1-81f5e46e30e8');
  const listed = [...handRoutedRoutes, ...projectRoutes].map(sample);
  const unlisted = [];
  let seen = 0;
  for (const file of ['accounts.mjs', 'oidc.mjs', 'invitation-join.mjs', 'server.mjs']) {
    const code = readFileSync(new URL('../src/server/' + file, import.meta.url), 'utf8');
    for (const [, source] of code.matchAll(/\/(\^\\\/(?:v1|auth)\\\/[^\n]*?\$)\/[a-z]*(?=[.,;) ])/g)) {
      seen += 1;
      if (!listed.some(path => new RegExp(source).test(path))) unlisted.push(file + ' /' + source + '/');
    }
  }
  assert.ok(seen >= 8, 'the scan finds the routers\' patterns (' + seen + ')');
  assert.deepEqual(unlisted, [], 'these patterns match no route in src/server/route-table.mjs');
});

test('the account router answers only the paths the table lists: a made-up neighbour is passed on, not answered', async () => {
  const {createAccounts} = await import('../src/server/accounts.mjs');
  const accounts = createAccounts({people: /** @type {any} */ ({}), sessions: /** @type {any} */ ({}), hasher: /** @type {any} */ ({}), limits: /** @type {any} */ ({}), origin: 'https://envsync.example.test', signup: false});
  const asked = [];
  const call = (method, path) => accounts.route(/** @type {any} */ ({request: {method, headers: {}}, response: {}, url: new URL(path, 'http://localhost'), parseBody: async () => ({}),
    reply: () => asked.push(path), problem: () => asked.push(path)}));
  for (const [method, path] of [['GET', '/v1/me/made-up'], ['POST', '/auth/made-up'], ['GET', '/v1/auth/made-up']]) {
    assert.equal(await call(method, path), false, method + ' ' + path);
  }
  assert.deepEqual(asked, []);
});
