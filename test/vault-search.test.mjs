import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {EnvSyncError} from '../src/errors.mjs';
import {envsyncInventory, searchNames} from '../src/vault-client.mjs';
import {accessKey, runCli, startStub} from './lib/vault-stub.mjs';

const canary = 'canary-' + 'u5h9e3l7q1';
const variables = {
  environments: ['production', 'staging'], total: 5, olderCli: false,
  items: [
    {key: 'DATABASE_URL', state: 'present', cells: {production: {status: 'present', summary: 'Stored'}, staging: {status: 'missing'}}, differs: true},
    {key: 'DATABASE_POOL', state: 'untracked', cells: {production: {status: 'present'}, staging: null}, differs: false},
  ],
};

test('search lists the names that match with their state in each environment', async () => {
  const stub = await startStub({variables});
  try {
    const result = await runCli(['search', 'database', '--address', stub.address, '--project', 'billing'], {env: {ENVSYNC_ACCESS_KEY: accessKey}});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DATABASE_URL\s+present\s+production: present {2}staging: missing/);
    assert.match(result.stdout, /DATABASE_POOL\s+untracked\s+production: present {2}staging: not tracked/);
    assert.match(result.stdout, /2 of 5 name\(s\)/);
    assert.deepEqual(stub.requests.map(request => request.path), ['/v1/projects/billing/variables?name=database']);
    const json = await runCli(['search', 'database', '--json', '--address', stub.address, '--project', 'billing'], {env: {ENVSYNC_ACCESS_KEY: accessKey}});
    assert.equal(JSON.parse(json.stdout).items[1].cells.staging, null);
  } finally {
    await stub.close();
  }
});

test('search refuses a bad name or a missing key before it asks, and shows no body in a failure', async () => {
  const where = {address: 'https://envsync.example.invalid', project: 'billing', key: accessKey};
  await assert.rejects(searchNames(where, 'a b'), EnvSyncError);
  await assert.rejects(searchNames({...where, key: ''}, 'ab'), /ENVSYNC_ACCESS_KEY/);
  await assert.rejects(searchNames(where, 'ab', async () => new Response(canary, {status: 500})), error => !error.message.includes(canary));
  await assert.rejects(searchNames(where, 'ab', async () => Response.json({items: canary})), error => error instanceof EnvSyncError && !error.message.includes(canary));
});

test('provider envsync collects the live names of an environment as an inventory, with no value', async () => {
  const stub = await startStub({values: {DATABASE_URL: canary, 'dotted.name': canary, PORT: '80'}});
  const directory = mkdtempSync(join(tmpdir(), 'envsync-inventory-'));
  try {
    const config = join(directory, 'collector.json');
    writeFileSync(config, JSON.stringify({provider: 'envsync', address: stub.address, project: 'billing', environment: 'production', scope: 'prod'}));
    const result = await runCli(['inventory', '--config', config], {env: {ENVSYNC_ACCESS_KEY: accessKey}});
    assert.equal(result.status, 0, result.stderr);
    const snapshot = JSON.parse(result.stdout);
    assert.deepEqual([snapshot.scope, snapshot.complete, snapshot.keys], ['prod', true, ['DATABASE_URL', 'PORT']]);
    assert(!result.stdout.includes(canary));
    assert.equal(stub.requests[0]?.path, '/v1/projects/billing/environments/production/inventory?scope=prod');
  } finally {
    rmSync(directory, {recursive: true, force: true});
    await stub.close();
  }
});

test('an inventory with a name no contract can declare is incomplete, and a broken answer is refused without quoting it', async () => {
  const config = {address: 'https://envsync.example.invalid', project: 'billing', environment: 'production'};
  const snapshot = await envsyncInventory(config, accessKey, async () => Response.json({scope: 'production', observedAt: '2026-01-01T00:00:00Z', complete: true, keys: ['A', 'b-c']}));
  assert.deepEqual([snapshot.complete, snapshot.keys], [false, ['A']]);
  await assert.rejects(envsyncInventory(config, accessKey, async () => Response.json({scope: canary, keys: canary})), error => error instanceof EnvSyncError && !error.message.includes(canary));
});
