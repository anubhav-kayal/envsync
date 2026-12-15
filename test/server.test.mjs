import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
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
