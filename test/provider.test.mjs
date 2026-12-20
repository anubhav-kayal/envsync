import assert from 'node:assert/strict';
import test from 'node:test';
import {EnvSyncError} from '../src/errors.mjs';
import {openBaoInventory, openBaoVersions, projectInventoryRequest, projectPolicyRequest, publishScan, rollbackKV} from '../src/provider.mjs';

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

test('version history reports metadata and excludes custom metadata or payloads', async () => {
  const {openBaoVersions} = await import('../src/provider.mjs');
  const result = await openBaoVersions(config, 'token', 'DB_URL', async (url, options) => {
    assert.equal(url.href, 'https://bao.example.invalid/v1/kv/metadata/billing/prod/DB_URL');
    assert.equal(options.redirect, 'error');
    return Response.json({data: {
      current_version: 2,
      custom_metadata: {secret: 'synthetic-value'},
      versions: {
        1: {created_time: '2026-12-09T12:00:00Z', deletion_time: '2026-12-10T13:00:00Z', destroyed: true},
        2: {created_time: '2026-12-10T12:00:00Z', deletion_time: '', destroyed: false},
      },
    }});
  });
  assert.equal(result.currentVersion, 2);
  assert.deepEqual(result.versions.map(({version, state}) => ({version, state})), [
    {version: 2, state: 'available'}, {version: 1, state: 'destroyed'},
  ]);
  assert(!JSON.stringify(result).includes('synthetic-value'));
});

test('version history does not request invalid provider paths', async () => {
  const {openBaoVersions} = await import('../src/provider.mjs');
  await assert.rejects(openBaoVersions(config, 'token', '../INVALID', () => assert.fail()));
  await assert.rejects(openBaoVersions(config, 'token', 'NOT_LISTED',
    async () => new Response(null, {status: 403})), /version metadata/);
});

test('an inventory report selects the separate ingestion resource', async () => {
  const payload = {address: 'https://envsync.example.invalid', project: 'billing', token: 'token',
    id: 'scan-id', report: {}, kind: 'inventory'};
  await publishScan(payload, async url => {
    assert.equal(url.pathname, '/v1/projects/billing/inventory-snapshots');
    return new Response(null, {status: 201});
  });
  await assert.rejects(publishScan({...payload, kind: 'unknown'}, () => assert.fail()));
});

test('inventory retrieval checks project and snapshot identifiers', async () => {
  const {projectInventoryRequest} = await import('../src/provider.mjs');
  const id = '00fd15a5-7c83-4848-9f77-eb0ec21bd638';
  const target = {address: 'https://envsync.example.invalid', project: 'billing', token: 'token'};
  await assert.rejects(projectInventoryRequest({...target, id: '../secret'}, () => assert.fail()),
    /Invalid inventory request/);
  await assert.rejects(projectInventoryRequest({...target, project: '..'}, () => assert.fail()),
    /Invalid inventory request/);
  const result = await projectInventoryRequest({...target, id}, async (url, request) => {
    assert.equal(url.pathname, '/v1/projects/billing/inventory-snapshots/' + id);
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.authorization, 'Bearer token');
    return Response.json({scope: 'prod', keys: []});
  });
  assert.deepEqual(result, {scope: 'prod', keys: []});
});

test('publishing deployments uses the event endpoint and retains explicit idempotency', async () => {
  const target = {
    address: 'https://envsync.example.invalid', project: 'billing', token: 'token',
    id: '00fd15a5-7c83-4848-9f77-eb0ec21bd638', report: {status: 'succeeded'}, kind: 'deployment',
  };
  const result = await publishScan(target, async (url, request) => {
    assert.equal(url.pathname, '/v1/projects/billing/deployments');
    assert.equal(request.headers['idempotency-key'], target.id);
    assert.deepEqual(JSON.parse(request.body), target.report);
    return new Response(null, {status: 201});
  });
  assert.equal(result.id, target.id);
});

test('loopback http is accepted for EnvSync servers only', async () => {
  const base = {project: 'billing', token: 'token', id: 'scan-id', report: {}};
  for (const address of ['http://127.0.0.1:8080', 'http://localhost:8080/', 'http://[::1]:8080', 'http://127.1.2.3']) {
    await publishScan({...base, address}, async url => {
      assert.equal(url.protocol, 'http:');
      assert.equal(url.pathname, '/v1/projects/billing/scans');
      return new Response(null, {status: 201});
    });
  }
  await projectPolicyRequest({address: 'http://localhost:8080', project: 'billing', token: 't'}, async url => {
    assert.equal(url.href, 'http://localhost:8080/v1/projects/billing/policy');
    return Response.json({version: 0});
  });
  await projectInventoryRequest({address: 'http://127.0.0.1:1', project: 'billing', token: 't'}, async () => Response.json([]));
  for (const address of ['http://envsync.example.invalid', 'http://localhost.example.invalid', 'http://127.0.0.1.example.invalid',
    'http://user:pw@127.0.0.1', 'http://127.0.0.1/?x=1', 'ftp://localhost', 'not a url']) {
    await assert.rejects(publishScan({...base, address}, () => assert.fail()), EnvSyncError, address);
  }
});

test('loopback http is refused for secret providers', async () => {
  for (const address of ['http://127.0.0.1:8200', 'http://localhost:8200', 'http://[::1]:8200']) {
    await assert.rejects(openBaoInventory({...config, address}, 'token', () => assert.fail()), /HTTPS provider address required/);
    await assert.rejects(openBaoVersions({...config, address}, 'token', 'DB_URL', () => assert.fail()), /HTTPS provider address required/);
    await assert.rejects(rollbackKV({...config, address}, 'token', {key: 'DB_URL', version: 1, expectedCurrent: 2, apply: true}, () => assert.fail()),
      /HTTPS provider address required/);
  }
});

test('server failures are told apart without echoing addresses or tokens', async () => {
  const payload = {address: 'https://envsync.example.invalid', project: 'billing', token: 'secret-token', id: 'scan-id', report: {}};
  const cases = [[401, /did not accept the credential/], [403, /not allowed/], [404, /does not know this project/],
    [429, /limiting requests/], [503, /failed \(status 503\)/], [409, /Report was not accepted/]];
  for (const [status, pattern] of cases) {
    await assert.rejects(publishScan(payload, async () => new Response(null, {status})), pattern);
  }
  const unreachable = publishScan(payload, async () => { throw new TypeError('fetch failed: https://envsync.example.invalid secret-token'); });
  await assert.rejects(unreachable, error => /Could not reach the EnvSync server/.test(error.message) && !/secret-token|example/.test(error.message));
  await assert.rejects(publishScan(payload, async () => { throw new DOMException('timed out', 'TimeoutError'); }), /did not answer in time/);
  await assert.rejects(projectPolicyRequest({address: payload.address, project: 'billing', token: 't'}, async () => new Response(null, {status: 401})),
    /did not accept the credential/);
  await assert.rejects(projectInventoryRequest({address: payload.address, project: 'billing', token: 't'}, async () => new Response(null, {status: 500})),
    /failed \(status 500\)/);
});

test('a stalled or dropped response body is named like a stalled request', async () => {
  const target = {address: 'https://envsync.example.invalid', project: 'billing', token: 'token'};
  const stalled = error => async () => new Response(new ReadableStream({pull() { throw error; }}), {status: 200});
  await assert.rejects(projectInventoryRequest(target, stalled(new DOMException('timed out', 'TimeoutError'))), /did not answer in time/);
  await assert.rejects(projectInventoryRequest(target, stalled(new TypeError('terminated'))), /Could not reach the EnvSync server/);
});
