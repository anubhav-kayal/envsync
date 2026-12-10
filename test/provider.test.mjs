import assert from 'node:assert/strict';
import test from 'node:test';
import {openBaoInventory, publishScan} from '../src/provider.mjs';

const config = {address: 'https://bao.example.invalid', mount: 'kv', prefix: 'billing/prod', scope: 'production'};

test('OpenBao collector requests only metadata and limits completeness to flat keys', async () => {
  const snapshot = await openBaoInventory(config, 'example-token', async (url, options) => {
    assert.equal(url.href, 'https://bao.example.invalid/v1/kv/metadata/billing/prod?list=true');
    assert.equal(options.redirect, 'error');
    return Response.json({data: {keys: ['PORT', 'DB_URL', 'nested/', 'PORT'], value: 'canary'}});
  });
  assert.equal(snapshot.complete, false);
  assert.deepEqual(snapshot.keys, ['DB_URL', 'PORT']);
  assert.equal(JSON.stringify(snapshot).includes('canary'), false);
});

test('OpenBao missing metadata is unknown and unsigned redirects are refused', async () => {
  const snapshot = await openBaoInventory(config, 'token', async () => new Response(null, {status: 404}));
  assert.equal(snapshot.complete, false);
  assert.deepEqual(snapshot.keys, []);
  await assert.rejects(openBaoInventory({...config, address: 'http://bao.example.invalid'}, 'token', () => assert.fail()));
});

test('report publisher requires HTTPS and sends its idempotency key', async () => {
  const payload = {address: 'https://envsync.example.invalid', project: 'billing', token: 'token', id: 'scan-id', report: {}};
  assert.deepEqual(await publishScan(payload, async (url, request) => {
    assert.equal(url.pathname, '/v1/projects/billing/scans');
    assert.equal(request.headers['idempotency-key'], 'scan-id');
    assert.equal(request.redirect, 'error');
    return new Response(null, {status: 201});
  }), {id: 'scan-id'});
  await assert.rejects(publishScan(payload, async () => new Response(null, {status: 409})));
});
