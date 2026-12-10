import assert from 'node:assert/strict';
import test from 'node:test';
import {cloudInventory} from '../src/cloud-inventory.mjs';
import {inventory, readiness} from '../src/policy.mjs';

test('Google Cloud inventory scopes absence to mapped names', () => {
  const config = {
    provider: 'gcp-secret-manager', scope: 'production', project: 'billing-prod',
    mapping: {DATABASE_URL: 'billing-database', MISSING: 'missing'},
  };
  const snapshot = inventory(cloudInventory(config, (_binary, args) => {
    assert.deepEqual(args.slice(0, 2), ['secrets', 'list']);
    assert(args.includes('--project=billing-prod'));
    return JSON.stringify([
      {name: 'projects/123/secrets/billing-database', value: 'canary'},
      {name: 'projects/123/secrets/unknown'},
    ]);
  }));
  assert.deepEqual(snapshot.keys, ['DATABASE_URL']);
  assert.equal(readiness(snapshot, 'production', 'MISSING').status, 'absent');
  assert.equal(readiness(snapshot, 'production', 'UNMAPPED').status, 'unknown');
  assert(!JSON.stringify(snapshot).includes('canary'));
});

test('Azure maps case-insensitive names and excludes disabled metadata from coverage', () => {
  const config = {
    provider: 'azure-key-vault', vault: 'billing-prod', scope: 'production',
    mapping: {DATABASE_URL: 'Database-Url', DISABLED: 'disabled', MISSING: 'missing'},
  };
  const snapshot = cloudInventory(config, (_binary, args) => {
    assert.deepEqual(args.slice(0, 3), ['keyvault', 'secret', 'list']);
    return JSON.stringify([
      {id: 'https://billing-prod.vault.azure.net/secrets/database-url', enabled: true},
      {id: 'https://billing-prod.vault.azure.net/secrets/disabled', enabled: false},
    ]);
  });
  assert.deepEqual(snapshot.keys, ['DATABASE_URL']);
  assert.deepEqual(snapshot.coveredKeys, ['DATABASE_URL', 'MISSING']);
  assert.equal(readiness(snapshot, 'production', 'DISABLED').status, 'unknown');
});

test('cloud inventory rejects ambiguous mappings and marks malformed listings incomplete', () => {
  const config = {provider: 'azure-key-vault', vault: 'billing-prod', scope: 'production', mapping: {PORT: 'port-1'}};
  assert.throws(() => cloudInventory({...config, mapping: {PORT: 'same', OTHER: 'SAME'}}, () => assert.fail()),
    /Duplicate cloud key mapping/);
  const snapshot = cloudInventory(config, () => '[{"id":null}]');
  assert.equal(snapshot.complete, false);
});
