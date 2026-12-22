import assert from 'node:assert/strict';
import test from 'node:test';
import {application} from '../src/server/server.mjs';
import {filterRows, parseVariableQuery} from '../src/server/variables.mjs';

const query = text => parseVariableQuery(new URLSearchParams(text));
const fresh = new Date().toISOString();
const check = (target, key, status) => ({target, scope: target.replace('/', '-'), key, status, evidence: [], observedAt: fresh, binding: {kind: 'inventory', key}});
const scan = {id: 'scan-1', receivedAt: fresh, payload: {version: 1, revision: 'a'.repeat(40), findings: [], checks: [
  check('web/production', 'DATABASE_URL', 'present'), check('web/staging', 'DATABASE_URL', 'absent'),
  check('web/production', 'PORT', 'present'), check('web/staging', 'PORT', 'present'),
]}};

test('the filters are state, differs, attention and part of a name, and a wrong one is refused', () => {
  assert.deepEqual(query('state=missing&differs=true&name=Data'), {state: 'missing', differs: true, attention: false, name: 'data'});
  for (const bad of ['state=lost', 'differs=yes', 'attention=1', 'name=a%20b', 'name=' + 'a'.repeat(101)]) {
    assert.equal(query(bad), null, bad);
  }
});

test('rows are filtered by state, by whether environments differ, by attention and by name', () => {
  const rows = [
    {key: 'DATABASE_URL', state: 'missing', differs: true, attention: true},
    {key: 'PORT', state: 'present', differs: false, attention: false},
  ];
  const keys = text => filterRows(rows, query(text)).map(row => row.key);
  assert.deepEqual(keys(''), ['DATABASE_URL', 'PORT']);
  assert.deepEqual(keys('state=present'), ['PORT']);
  assert.deepEqual(keys('differs=true'), ['DATABASE_URL']);
  assert.deepEqual(keys('attention=true'), ['DATABASE_URL']);
  assert.deepEqual(keys('name=port'), ['PORT']);
});

function call(server, path, token) {
  return new Promise(resolve => server.emit('request', {method: 'GET', url: path, headers: {authorization: 'Bearer ' + token}}, {
    writeHead(status) { this.status = status; },
    end(body) { resolve({status: this.status, body: JSON.parse(body)}); },
  }));
}

test('the variables of a project work with a file credential and no accounts, and need a reader', async () => {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  const server = application({
    projects: new Map([['billing', {reader, writer}]]),
    store: {latestScan: async () => scan, latestInventories: async () => []},
  });
  assert.equal((await call(server, '/v1/projects/billing/variables', writer)).status, 401);
  assert.equal((await call(server, '/v1/projects/other/variables', reader)).status, 401);
  assert.equal((await call(server, '/v1/projects/billing/variables?state=lost', reader)).status, 400);
  const {status, body} = await call(server, '/v1/projects/billing/variables?differs=true', reader);
  assert.equal(status, 200);
  assert.deepEqual(body.environments, ['production', 'staging']);
  assert.equal(body.total, 2);
  assert.deepEqual(body.items.map(row => row.key), ['DATABASE_URL']);
  assert.equal(body.items[0].cells.staging.summary, 'Missing in 1 of 1');
  assert.equal(body.scan.id, 'scan-1');
});

test('a project with no report has no names and no scan', async () => {
  const reader = 'r'.repeat(32);
  const server = application({
    projects: new Map([['billing', {reader, writer: 'w'.repeat(32)}]]),
    store: {latestScan: async () => null, latestInventories: async () => []},
  });
  const {status, body} = await call(server, '/v1/projects/billing/variables', reader);
  assert.equal(status, 200);
  assert.deepEqual(body, {scan: null, environments: [], olderCli: false, total: 0, items: []});
});

test('the variables of an older report are read with scan=<id>, and a wrong or unknown id is refused', async () => {
  const reader = 'r'.repeat(32);
  const older = '11111111-1111-4111-8111-111111111111';
  const oldScan = {id: older, receivedAt: fresh, payload: {...scan.payload, revision: 'b'.repeat(40), checks: [check('web/production', 'OLD_ONLY', 'present')]}};
  const server = application({
    projects: new Map([['billing', {reader, writer: 'w'.repeat(32)}]]),
    store: {latestScan: async () => scan, latestInventories: async () => [], scanById: async (project, id) => project === 'billing' && id === older ? oldScan : null},
  });
  const newest = await call(server, '/v1/projects/billing/variables', reader);
  assert.deepEqual(newest.body.items.map(row => row.key), ['DATABASE_URL', 'PORT']);
  const {status, body} = await call(server, '/v1/projects/billing/variables?scan=' + older, reader);
  assert.equal(status, 200);
  assert.deepEqual(body.items.map(row => row.key), ['OLD_ONLY']);
  assert.equal(body.scan.id, older);
  assert.equal(body.scan.revision, 'b'.repeat(40));
  assert.equal((await call(server, '/v1/projects/billing/variables?scan=not-an-id', reader)).status, 400);
  assert.equal((await call(server, '/v1/projects/billing/variables?scan=22222222-2222-4222-8222-222222222222', reader)).status, 404);
});
