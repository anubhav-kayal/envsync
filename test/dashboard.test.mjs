import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import test from 'node:test';
import {loadAssets} from '../src/server/web-assets.mjs';
import {flush, launch} from '../test-support/dom-stub.mjs';

test('first visit shows sample evidence without credentials or project requests', async () => {
  const requests = [];
  const {get} = await launch(async path => {
    requests.push(path);
    return Response.json({oidc: false});
  });
  await flush();
  assert.deepEqual(requests, ['/v1/auth/methods']);
  assert.equal(get('scope').textContent, 'Sample project / Billing');
  assert.equal(get('trace-title').textContent, 'DATABASE_URL');
  const [missing] = get('summary').children;
  assert.equal(missing.children[0].textContent, 1);
  const variable = get('checks').children[2].children[0].children[0];
  variable.trigger('click');
  assert.equal(get('trace-title').textContent, 'PAYMENT_API_KEY');
  assert.equal(get('files').children[0].textContent, 'src/billing/payments.ts:8');
  assert.equal(get('token').required, undefined);
});

test('invalid credentials show a specific error while sample data remains visible', async () => {
  const {get} = await launch(async path => path === '/v1/auth/methods'
    ? Response.json({oidc: false})
    : new Response(null, {status: 401}));
  get('project').value = 'billing';
  get('token').value = 'invalid';
  get('connect').trigger('submit');
  await flush();
  assert.match(get('connection-status').textContent, /reader token/);
  assert.equal(get('scope').textContent, 'Sample project / Billing');
  assert.equal(get('checks').children.length, 4);
});

test('a connected project replaces the sample and the token is cleared from the form', async () => {
  const {get} = await launch(async (path, options) => {
    if (path === '/v1/auth/methods') return Response.json({oidc: true});
    assert.equal(options.headers.authorization, 'Bearer fixture');
    if (path.endsWith('/audit-events')) return Response.json({items: []});
    if (path.endsWith('/scans')) {
      return Response.json({items: [{id: 'scan', revision: 'a'.repeat(40), receivedAt: '2026-12-10T00:00:00Z'}]});
    }
    return Response.json({checks: [{key: 'PORT', target: 'app/production', status: 'present', evidence: []}], findings: []});
  });
  await flush();
  assert.equal(get('sso').hidden, false);
  assert.equal(get('token').required, false);
  get('project').value = 'billing';
  get('token').value = 'fixture';
  get('connect').trigger('submit');
  await flush();
  assert.equal(get('scope').textContent, 'Connected project / billing');
  assert.equal(get('trace-title').textContent, 'PORT');
  assert.equal(get('token').value, '');
  get('sample').trigger('click');
  assert.equal(get('checks').children.length, 4);
  assert.equal(get('history').hidden, true);
});

test('signed-in users can open a project without pasting a connection token', async () => {
  const {get} = await launch(async (path, options) => {
    if (path === '/v1/auth/methods') return Response.json({oidc: true});
    if (path === '/v1/me/projects') return Response.json({items: [{project: 'billing', role: 'viewer'}]});
    assert.equal(options.headers.authorization, undefined);
    if (path.endsWith('/audit-events')) return Response.json({items: []});
    if (path.endsWith('/scans')) {
      return Response.json({items: [{id: 'scan', revision: 'a'.repeat(40), receivedAt: '2026-12-10T00:00:00Z'}]});
    }
    return Response.json({checks: [], findings: []});
  });
  await flush();
  assert.equal(get('assigned').hidden, false);
  const first = get('memberships').children[0].children[0];
  assert.equal(first.textContent, 'billing');
  first.trigger('click');
  await flush();
  assert.equal(get('scope').textContent, 'Connected project / billing');
});

test('the page is served with every module it imports and nothing inline', async () => {
  const assets = await loadAssets();
  const page = assets.get('/').body.toString();
  assert.match(page, /<script src="\/boot\.js" type="module"><\/script>/);
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(page, /\sstyle=|\son[a-z]+=/);
  assert.doesNotMatch(page, /https?:\/\//);
  const names = new Set([...assets.keys()]);
  const web = (await readdir(new URL('../src/server/web/', import.meta.url))).filter(name => /\.(js|css|html)$/.test(name));
  assert.equal(names.size, web.length);
  for (const [path, {type, body}] of assets) {
    if (!path.endsWith('.js')) continue;
    assert.match(type, /^text\/javascript/);
    for (const [, target] of body.toString().matchAll(/from '(\.\/[\w-]+\.js)'/g)) {
      assert.ok(names.has(target.slice(1)), path + ' imports ' + target + ', which is not served');
    }
    assert.doesNotMatch(body.toString(), /https?:\/\/|\beval\(|\binnerHTML\b/);
  }
});
