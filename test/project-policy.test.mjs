import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

test('project policy checks maintainer credentials and prevents stale edits', async () => {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  const maintainer = 'm'.repeat(32);
  let current;
  const api = application({
    projects: new Map([['billing', {reader, writer, maintainer}]]),
    store: {
      getPolicy: async () => current,
      async updatePolicy(project, version, policy) {
        assert.equal(project, 'billing');
        if ((current?.version ?? 0) !== version) return null;
        current = {version: version + 1, policy};
        return current;
      },
    },
  });
  const send = (method, token, ifMatch, payload = {mode: 'blocking'}) => new Promise(resolve => {
    api.emit('request', Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
      method, url: '/v1/projects/billing/policy',
      headers: {authorization: 'Bearer ' + token, 'content-type': 'application/merge-patch+json', 'if-match': ifMatch},
    }), {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(data) { resolve({status: this.status, headers: this.headers, body: JSON.parse(data)}); },
    });
  });
  assert.equal((await send('GET', reader)).headers.etag, '"0"');
  assert.equal((await send('PATCH', writer, '"0"')).status, 401);
  assert.equal((await send('PATCH', maintainer)).status, 428);
  assert.equal((await send('PATCH', maintainer, '"0"', {unknown: true})).status, 400);
  assert.deepEqual((await send('PATCH', maintainer, '"0"')).body, {version: 1, policy: {mode: 'blocking'}});
  assert.equal((await send('PATCH', maintainer, '"0"')).status, 412);
  assert.deepEqual((await send('PATCH', maintainer, '"1"', {mode: null})).body, {version: 2, policy: {}});
});

test('CLI policy transport requires a version for updates and refuses redirects', async () => {
  const {projectPolicyRequest} = await import('../src/provider.mjs');
  const target = {address: 'https://envsync.example.invalid', project: 'billing', token: 'fixture'};
  await assert.rejects(projectPolicyRequest({...target, patch: {}}, () => assert.fail()), /Invalid policy request/);
  const result = await projectPolicyRequest({...target, patch: {mode: 'blocking'}, version: '0'}, async (url, request) => {
    assert.equal(url.pathname, '/v1/projects/billing/policy');
    assert.equal(request.method, 'PATCH');
    assert.equal(request.headers['if-match'], '"0"');
    assert.equal(request.redirect, 'error');
    return Response.json({version: 1, policy: {mode: 'blocking'}});
  });
  assert.equal(result.version, 1);
});
