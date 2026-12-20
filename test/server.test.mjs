import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {memoryLimits} from '../src/server/limits.mjs';
import {application} from '../src/server/server.mjs';

test('scan ingestion enforces project role and stores only declared metadata', async () => {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  let stored;
  const server = application({
    projects: new Map([['billing', {reader, writer}]]),
    store: {
      async insert(project, id, report) {
        stored = {project, id, report};
        return {id};
      },
    },
  });
  const post = token => new Promise(resolve => {
    const body = JSON.stringify({version: 1, revision: 'a'.repeat(40), findings: [], checks: [], value: 'discard-me'});
    const request = Object.assign(Readable.from([Buffer.from(body)]), {
      method: 'POST', url: '/v1/projects/billing/scans',
      headers: {authorization: 'Bearer ' + token, 'idempotency-key': '24a5fb33-3666-4d73-8dd1-81f5e46e30e8'},
    });
    server.emit('request', request, {
      writeHead(status) { this.status = status; },
      end() { resolve(this.status); },
    });
  });
  assert.equal(await post(reader), 401);
  assert.equal(await post(writer), 201);
  assert.deepEqual(stored.report, {version: 1, revision: 'a'.repeat(40), findings: [], checks: []});
});

test('audit history is a read-only project resource', async () => {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  const ids = [];
  const server = application({
    projects: new Map([['billing', {reader, writer}]]),
    store: {
      async audit(project) {
        ids.push(project);
        return [{scanId: 'scan', action: 'scan.published'}];
      },
    },
  });
  const get = (method, token, project) => new Promise(resolve => {
    server.emit('request', {
      method,
      url: '/v1/projects/' + project + '/audit-events',
      headers: {authorization: 'Bearer ' + token},
    }, {
      writeHead(status) { this.status = status; },
      end(body) { resolve({status: this.status, body: JSON.parse(body)}); },
    });
  });
  assert.equal((await get('GET', writer, 'billing')).status, 401);
  assert.equal((await get('GET', reader, 'another-project')).status, 401);
  assert.equal((await get('POST', writer, 'billing')).status, 405);
  const {status, body} = await get('GET', reader, 'billing');
  assert.equal(status, 200);
  assert.deepEqual(body.items, [{scanId: 'scan', action: 'scan.published'}]);
  assert.deepEqual(ids, ['billing']);
});

test('published contract changes preserve known constraint names only', async () => {
  const {safeReport} = await import('../src/server/report.mjs');
  const report = {
    version: 1, revision: 'b'.repeat(40), checks: [],
    findings: [{rule: 'contract-tightened', target: 'app/prod', key: 'PORT', changes: ['maximum']}],
  };
  assert.deepEqual(safeReport(report).findings[0].changes, ['maximum']);
  report.findings[0].changes = ['arbitrary payload canary'];
  assert.throws(() => safeReport(report), TypeError);
});

test('inventory snapshots keep only covered names and metadata', async () => {
  const {safeInventory} = await import('../src/server/report.mjs');
  const report = safeInventory({
    scope: 'production', observedAt: '2026-12-10T00:00:00Z', complete: true,
    keys: ['Z', 'PORT', 'PORT'], coveredKeys: ['PORT', 'Z', 'OTHER'],
    value: 'not-in-report',
  });
  assert.deepEqual(report.keys, ['PORT', 'Z']);
  assert.deepEqual(report.coveredKeys, ['OTHER', 'PORT', 'Z']);
  assert(!Object.hasOwn(report, 'value'));
  assert.throws(() => safeInventory({...report, keys: Array(5001).fill('PORT')}));
});

test('readiness reports database outage without leaking database errors', async () => {
  const server = application({
    projects: new Map(),
    store: {ready: async () => { throw new Error('synthetic-private-host'); }},
  });
  const get = path => new Promise(resolve => server.emit('request', {
    method: 'GET', url: path, headers: {},
  }, {
    writeHead(status) { this.status = status; },
    end(body) { resolve({status: this.status, body}); },
  }));
  assert.equal((await get('/healthz')).status, 200);
  const result = await get('/readyz');
  assert.equal(result.status, 503);
  assert(!result.body.includes('synthetic-private-host'));
});

test('deployment events omit untrusted metadata and can be retrieved using reader credentials', async () => {
  const {safeDeployment} = await import('../src/server/report.mjs');
  const fixture = {
    version: 1, deploymentId: 'ci-25', revision: 'a'.repeat(40), target: 'billing/production',
    status: 'failed', occurredAt: '2026-12-10T10:00:00Z',
  };
  const event = safeDeployment({...fixture, log: 'canary'});
  assert.equal(event.status, 'failed');
  assert.equal(event.occurredAt, '2026-12-10T10:00:00.000Z');
  assert(!Object.hasOwn(event, 'log'));
  assert.throws(() => safeDeployment({...fixture, occurredAt: null}));
  assert.throws(() => safeDeployment({...fixture, revision: 'not-a-commit'}));
  const token = 'r'.repeat(32);
  const api = application({
    projects: new Map([['billing', {reader: token, writer: 'w'.repeat(32)}]]),
    store: {listDeployments: async project => {
      assert.equal(project, 'billing');
      return [event];
    }},
  });
  const result = await new Promise(resolve => api.emit('request', {
    method: 'GET', url: '/v1/projects/billing/deployments', headers: {authorization: 'Bearer ' + token},
  }, {
    writeHead(status) { this.status = status; },
    end(data) { resolve({status: this.status, body: JSON.parse(data)}); },
  }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.items, [event]);
});

test('a malformed request target is a 400 and writes no error log', async () => {
  const server = application({projects: new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]]), store: {}});
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const status = await new Promise(resolve => {
      const request = Object.assign(Readable.from([]), {method: 'GET', url: '//', headers: {}});
      server.emit('request', request, {
        writeHead(code) { this.status = code; },
        end() { resolve(this.status); },
      });
    });
    assert.equal(status, 400);
    assert.deepEqual(logged, []);
  } finally {
    console.error = original;
  }
});

function limited({trustedProxies, now} = {}) {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  const projects = new Map([['billing', {reader, writer}], ['search', {reader: 'q'.repeat(32), writer: 'p'.repeat(32)}]]);
  const limits = memoryLimits({now});
  const server = application({
    projects, limits, trustedProxies, credentialLimits: limits,
    store: {async list() { return []; }},
  });
  const get = (token, {project = 'billing', peer = '203.0.113.9', forwarded} = {}) => new Promise(resolve => {
    server.emit('request', {
      method: 'GET', url: '/v1/projects/' + project + '/scans', socket: {remoteAddress: peer},
      headers: {authorization: 'Bearer ' + token, ...(forwarded ? {'x-forwarded-for': forwarded} : {})},
    }, {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end() { resolve({status: this.status, retryAfter: this.headers['retry-after']}); },
    });
  });
  return {get, reader, limits};
}

const guess = index => String(index).padStart(32, 'x');

test('failed credentials are limited per project credential and answer 429 with Retry-After', async () => {
  const {get, reader} = limited();
  for (let index = 0; index < 19; index++) assert.equal((await get('x'.repeat(32))).status, 401);
  const tipped = await get('x'.repeat(32));
  assert.equal(tipped.status, 429);
  assert.equal(tipped.retryAfter, '900');
  assert.equal((await get('x'.repeat(32))).status, 429);
  // Another guess, another project, and a valid token are unaffected.
  assert.equal((await get('y'.repeat(32))).status, 401);
  assert.equal((await get('x'.repeat(32), {project: 'search'})).status, 401);
  assert.equal((await get(reader)).status, 200);
});

test('a valid token works while its shared address is over the limit', async () => {
  const {get, reader} = limited({trustedProxies: parseTrustedProxies('10.0.0.0/8')});
  // Behind the proxy, many different bad guesses from one caller fill the address bucket.
  for (let index = 0; index < 59; index++) assert.equal((await get(guess(index), {peer: '10.0.0.5', forwarded: '198.51.100.7'})).status, 401);
  assert.equal((await get(guess(100), {peer: '10.0.0.5', forwarded: '198.51.100.7'})).status, 429);
  assert.equal((await get(guess(101), {peer: '10.0.0.5', forwarded: '198.51.100.7'})).status, 429);
  assert.equal((await get(reader, {peer: '10.0.0.5', forwarded: '198.51.100.7'})).status, 200);
  // Someone else behind the same proxy is a different address and is not blocked.
  assert.equal((await get(guess(102), {peer: '10.0.0.5', forwarded: '198.51.100.8'})).status, 401);
});

test('a forged forwarded address does not escape or move the limit', async () => {
  const {get} = limited({trustedProxies: parseTrustedProxies('10.0.0.0/8')});
  // The proxy appends the real peer on the right; the client varies only the left entry.
  for (let index = 0; index < 59; index++) {
    assert.equal((await get(guess(index), {peer: '10.0.0.5', forwarded: '1.1.1.' + (index % 250) + ', 198.51.100.7'})).status, 401);
  }
  assert.equal((await get(guess(100), {peer: '10.0.0.5', forwarded: '9.9.9.9, 198.51.100.7'})).status, 429);
  // A direct, untrusted peer cannot pick its address with the header.
  const direct = limited({trustedProxies: parseTrustedProxies('10.0.0.0/8')});
  for (let index = 0; index < 59; index++) assert.equal((await direct.get(guess(index), {forwarded: '8.8.8.' + (index % 250)})).status, 401);
  assert.equal((await direct.get(guess(100), {forwarded: '7.7.7.7'})).status, 429);
});

test('without declared proxies there is no address limit, only the credential limit', async () => {
  const {get} = limited();
  for (let index = 0; index < 100; index++) assert.equal((await get(guess(index))).status, 401);
});

test('addresses are limited when proxies are declared as none', async () => {
  const {get} = limited({trustedProxies: parseTrustedProxies('none')});
  for (let index = 0; index < 60; index++) await get(guess(index));
  assert.equal((await get(guess(500))).status, 429);
  assert.equal((await get(guess(501), {peer: '203.0.113.10'})).status, 401);
});

test('blocks end on schedule, and unknown projects share one bucket', async () => {
  let time = 0;
  const {get} = limited({now: () => time});
  for (let index = 0; index < 20; index++) await get('x'.repeat(32), {project: 'missing-' + index});
  assert.equal((await get('x'.repeat(32), {project: 'missing-other'})).status, 429);
  time = 901000;
  assert.equal((await get('x'.repeat(32), {project: 'missing-other'})).status, 401);
});

function recording(failing = false) {
  const keys = new Set();
  const inner = memoryLimits();
  return {
    keys,
    async check(key) { if (failing) throw new Error('down'); return inner.check(key); },
    async fail(key, rule) {
      if (failing) throw new Error('down');
      keys.add(key);
      return inner.fail(key, rule);
    },
    async clear(key) { return inner.clear(key); },
    async forgive(key) { return inner.forgive(key); },
  };
}

function plain(options) {
  const projects = new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]]);
  const server = application({projects, store: {async list() { return []; }}, ...options});
  return (token, peer = '203.0.113.9') => new Promise(resolve => {
    server.emit('request', {
      method: 'GET', url: '/v1/projects/billing/scans', socket: {remoteAddress: peer},
      headers: {authorization: 'Bearer ' + token},
    }, {
      writeHead(status) { this.status = status; },
      end() { resolve(this.status); },
    });
  });
}

test('invented tokens never reach the durable store unless an address limit bounds them', async () => {
  const durable = recording();
  const get = plain({limits: durable});
  for (let index = 0; index < 300; index++) assert.equal(await get(guess(index)), 401);
  assert.equal(durable.keys.size, 0, 'no durable row per attacker-chosen token');

  const bounded = recording();
  const behind = plain({limits: bounded, trustedProxies: parseTrustedProxies('none')});
  for (let index = 0; index < 500; index++) await behind(guess(index));
  assert.ok(bounded.keys.size <= 61, 'rows stop growing once the address is blocked, got ' + bounded.keys.size);
});

test('a failing limit store still answers 401 for a bad credential', async () => {
  const get = plain({limits: recording(true), trustedProxies: parseTrustedProxies('none')});
  assert.equal(await get(guess(1)), 401);
});

test('addresses inside one IPv6 /64 share an address bucket', async () => {
  const get = plain({limits: memoryLimits(), trustedProxies: parseTrustedProxies('none')});
  for (let index = 0; index < 60; index++) await get(guess(index), '2001:db8:1:2::' + (index + 1).toString(16));
  assert.equal(await get(guess(900), '2001:db8:1:2:ffff::7'), 429);
  assert.equal(await get(guess(901), '2001:db8:1:3::1'), 401, 'another /64 is unaffected');
});
