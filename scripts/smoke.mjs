import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const [, , rawAddress, credentialsFile] = process.argv;
if (!rawAddress || !credentialsFile) {
  throw new Error('Usage: node scripts/smoke.mjs ADDRESS PROJECT_CREDENTIALS_FILE');
}
const address = new URL(rawAddress);
if (address.protocol !== 'https:' && !(address.protocol === 'http:' && address.hostname === '127.0.0.1')) {
  throw new Error('Use HTTPS or an HTTP loopback test endpoint.');
}
const [project, other] = JSON.parse(await readFile(credentialsFile, 'utf8'));
const root = '/v1/projects/' + encodeURIComponent(project.id);
const id = randomUUID();
const example = {
  version: 1,
  revision: 'a'.repeat(40),
  checks: [{
    key: 'DATABASE_URL', target: 'billing/production', status: 'absent',
    evidence: [{file: 'billing.ts', line: 1, column: 5}],
  }],
  findings: [{rule: 'missing-required', target: 'billing/production', key: 'DATABASE_URL'}],
  unrecognized: 'synthetic-redaction-canary',
};

function send(path, {token = undefined, body = undefined, method = 'GET'} = {}) {
  return fetch(new URL(path, address), {
    method, redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(token ? {authorization: 'Bearer ' + token} : {}),
      ...(body ? {'content-type': 'application/json', 'idempotency-key': id} : {}),
    },
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
}

async function expect(path, code, options) {
  const response = await send(path, options);
  assert.equal(response.status, code, path);
  return response.text();
}

await expect('/', 200);
await expect('/app/app.js', 200);
await expect('/app/app.css', 200);
await expect(root + '/scans', 401);
if (other) {
  await expect(root + '/scans', 401, {token: other.reader});
}
await expect(root + '/scans', 401, {token: project.reader, method: 'POST', body: example});
await expect(root + '/scans', 201, {token: project.writer, method: 'POST', body: example});
await expect(root + '/scans', 201, {token: project.writer, method: 'POST', body: example});
await expect(root + '/scans', 409, {
  token: project.writer, method: 'POST', body: {...example, revision: 'b'.repeat(40)},
});
await expect(root + '/scans', 401, {token: project.writer});

const read = {token: project.reader};
const {items} = JSON.parse(await expect(root + '/scans', 200, read));
assert(items.some(item => item.id === id && item.revision === example.revision));
const persisted = await expect(root + '/scans/' + id, 200, read);
assert(!persisted.includes(example.unrecognized));
const graph = JSON.parse(await expect(root + '/scans/' + id + '/graph?key=DATABASE_URL', 200, read));
assert.deepEqual(graph.files, ['billing.ts']);
assert.deepEqual(graph.targets, ['billing/production']);
const audit = JSON.parse(await expect(root + '/audit-events', 200, read));
assert.equal(audit.items.filter(item => item.scanId === id && item.action === 'scan.published').length, 1);
const inventory = {
  scope: 'production', observedAt: new Date().toISOString(), complete: true,
  keys: ['PORT'], coveredKeys: ['PORT', 'DATABASE_URL'], value: 'inventory-canary',
};
await expect(root + '/inventory-snapshots', 401, {token: project.reader, method: 'POST', body: inventory});
await expect(root + '/inventory-snapshots', 201, {token: project.writer, method: 'POST', body: inventory});
await expect(root + '/inventory-snapshots', 201, {token: project.writer, method: 'POST', body: inventory});
await expect(root + '/inventory-snapshots', 409, {
  token: project.writer, method: 'POST', body: {...inventory, keys: []},
});
const observations = JSON.parse(await expect(root + '/inventory-snapshots', 200, read));
assert(observations.items.some(observation => observation.id === id && observation.scope === 'production'));
const snapshot = JSON.parse(await expect(root + '/inventory-snapshots/' + id, 200, read));
assert.deepEqual(snapshot.keys, ['PORT']);
assert.deepEqual(snapshot.coveredKeys, ['DATABASE_URL', 'PORT']);
assert(!Object.hasOwn(snapshot, 'value'));
console.log('Inventory snapshots passed permission, idempotency, retrieval, and redaction checks.');
if (project.maintainer) {
  const path = root + '/policy';
  const initial = await send(path, {token: project.reader});
  assert.equal(initial.status, 200);
  const version = initial.headers.get('etag');
  const {policy} = await initial.json();
  const edit = token => fetch(new URL(path, address), {
    method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/merge-patch+json', 'if-match': version},
    body: JSON.stringify(policy),
  });
  const unauthorized = await edit(project.writer);
  assert.equal(unauthorized.status, 401);
  await unauthorized.body?.cancel();
  const saved = await edit(project.maintainer);
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).policy, policy);
  const stale = await edit(project.maintainer);
  assert.equal(stale.status, 412);
  await stale.body?.cancel();
  console.log('Project policy honors role separation and rejects stale edits.');
}
console.log('Dashboard assets, scoped access, persistence, graph, audit, and idempotent publishing passed.');
