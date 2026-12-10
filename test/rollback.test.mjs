import assert from 'node:assert/strict';
import test from 'node:test';
import {rollbackKV} from '../src/provider.mjs';

const config = {address: 'https://bao.example.invalid', mount: 'kv', prefix: 'billing/prod', scope: 'production'};
const plan = {key: 'DATABASE_URL', version: 1, expectedCurrent: 2};
const versions = {data: {current_version: 2, versions: {
  1: {created_time: '2026-12-09T10:00:00Z', destroyed: false},
  2: {created_time: '2026-12-09T11:00:00Z', destroyed: false},
}}};

test('rollback defaults to a metadata-only plan', async () => {
  const calls = [];
  const result = await rollbackKV(config, 'metadata-token', plan, async url => {
    calls.push(url.pathname);
    return Response.json(versions);
  });
  assert.deepEqual(calls, ['/v1/kv/metadata/billing/prod/DATABASE_URL']);
  assert.equal(result.status, 'planned');
});

test('rollback applies one CAS write and returns only new version metadata', async () => {
  let step = 0;
  const canary = 'synthetic-provider-value';
  const result = await rollbackKV(config, 'operator-token', {...plan, apply: true}, async (url, request) => {
    step++;
    if (step === 1) return Response.json(versions);
    if (step === 2) {
      assert.equal(url.search, '?version=1');
      assert.equal(url.pathname, '/v1/kv/data/billing/prod/DATABASE_URL');
      return Response.json({data: {metadata: {version: 1, destroyed: false}, data: {value: canary}}});
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(JSON.parse(request.body), {options: {cas: 2}, data: {value: canary}});
    return Response.json({data: {version: 3}});
  });
  assert.equal(step, 3);
  assert.equal(result.newVersion, 3);
  assert(!JSON.stringify(result).includes(canary));
});

test('a stale expected version or rejected CAS aborts without retries', async () => {
  await assert.rejects(rollbackKV(config, 'token', {...plan, expectedCurrent: 3}, async () => Response.json(versions)),
    /preconditions failed/);
  let step = 0;
  await assert.rejects(rollbackKV(config, 'token', {...plan, apply: true}, async () => {
    step++;
    if (step === 1) return Response.json(versions);
    if (step === 2) return Response.json({data: {metadata: {version: 1, destroyed: false}, data: {value: 'canary'}}});
    return new Response('canary', {status: 400});
  }), /Write was rejected/);
  assert.equal(step, 3);
});

test('unsafe version numbers fail without using a provider token', async () => {
  await assert.rejects(rollbackKV(config, 'token', {...plan, version: 2}, () => assert.fail()), /historical version/);
  await assert.rejects(rollbackKV(config, 'token', {...plan, expectedCurrent: NaN}, () => assert.fail()), /historical version/);
});
