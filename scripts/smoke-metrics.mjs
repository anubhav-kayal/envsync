import assert from 'node:assert/strict';

const [, , target] = process.argv;
const token = process.env.ENVSYNC_METRICS_TOKEN;
if (!target || !token) throw new Error('Usage: ENVSYNC_METRICS_TOKEN=… node scripts/smoke-metrics.mjs URL');
const origin = new URL(target);
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) {
  throw new Error('Use HTTPS or an HTTP loopback test endpoint.');
}

const read = (path, headers) => fetch(new URL(path, origin), {
  headers, redirect: 'error', signal: AbortSignal.timeout(10000),
});
const unauthorized = await read('/metrics');
assert.equal(unauthorized.status, 401);
await unauthorized.body?.cancel();

const health = await read('/healthz');
assert.equal(health.status, 200);
await health.body?.cancel();

const response = await read('/metrics', {authorization: 'Bearer ' + token});
assert.equal(response.status, 200);
assert.match(response.headers.get('content-type'), /^text\/plain/);
const data = await response.text();
assert.match(data, /envsync_http_requests_total\{method="GET",route="health",status_class="2xx"} [1-9]\d*/);
assert.match(data, /envsync_http_request_duration_seconds_count\{method="GET",route="health"} [1-9]\d*/);
assert(!data.includes(token));
console.log('Live metrics authenticate the scrape and expose health counters and latency.');
