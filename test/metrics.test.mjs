import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {metadataMetrics} from '../src/server/metrics.mjs';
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
