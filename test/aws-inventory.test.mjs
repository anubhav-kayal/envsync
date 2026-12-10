import assert from 'node:assert/strict';
import test from 'node:test';
import {awsInventory} from '../src/aws-inventory.mjs';

const config = {
  provider: 'aws-secrets-manager',
  region: 'us-east-1',
  prefix: 'billing/production/',
  scope: 'billing-prod',
  profile: 'sandbox',
};

test('AWS inventory uses metadata listing and returns only direct key names', () => {
  const snapshot = awsInventory(config, (file, args, options) => {
    assert.equal(file, process.env.ENVSYNC_AWS ?? 'aws');
    assert.deepEqual(args.slice(0, 4), ['secretsmanager', 'list-secrets', '--region', 'us-east-1']);
    assert.deepEqual(JSON.parse(args[args.indexOf('--filters') + 1]),
      [{Key: 'name', Values: ['billing/production/']}]);
    assert.deepEqual(args.slice(-2), ['--profile', 'sandbox']);
    assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true');
    return JSON.stringify({
      SecretList: ['billing/production/PORT', 'billing/production/API_KEY', 'billing/production/PORT'],
      other: 'synthetic-secret',
      NextToken: null,
    });
  });
  assert.equal(snapshot.complete, true);
  assert.deepEqual(snapshot.keys, ['API_KEY', 'PORT']);
  assert(!JSON.stringify(snapshot).includes('synthetic-secret'));
});

test('a capped AWS page or unmappable name makes inventory incomplete', () => {
  for (const response of [
    {SecretList: ['billing/production/PORT'], NextToken: 'opaque-token'},
    {SecretList: ['billing/production/PORT', 'billing/production/nested/KEY']},
    {SecretList: ['billing/production/PORT', 'outside/PORT']},
  ]) {
    const result = awsInventory(config, () => JSON.stringify(response));
    assert.deepEqual(result.keys, ['PORT']);
    assert.equal(result.complete, false);
    assert(!Object.hasOwn(result, 'NextToken'));
  }
});

test('invalid AWS arguments are rejected before invoking the CLI', () => {
  for (const patch of [{region: '--region'}, {profile: '--debug'}, {prefix: 'billing'}, {scope: ''}]) {
    assert.throws(() => awsInventory({...config, ...patch}, () => assert.fail()), /Invalid AWS/);
  }
  assert.throws(() => awsInventory(config, () => JSON.stringify({SecretList: [{Name: 'PORT'}]})),
    /Invalid AWS inventory response/);
});

test('AWS collection honors a trusted executable override and never requests payload access', () => {
  const previous = process.env.ENVSYNC_AWS;
  process.env.ENVSYNC_AWS = '/trusted/aws-cli';
  try {
    const output = awsInventory(config, (file, args, options) => {
      assert.equal(file, '/trusted/aws-cli');
      assert.equal(args[1], 'list-secrets');
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
      assert(args.includes('--no-cli-auto-prompt'));
      return '{"SecretList":[]}';
    });
    assert.deepEqual(output.keys, []);
  } finally {
    if (previous === undefined) delete process.env.ENVSYNC_AWS;
    else process.env.ENVSYNC_AWS = previous;
  }
});
