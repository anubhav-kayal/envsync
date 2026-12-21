import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {accessKey, runCli, startStub} from './lib/vault-stub.mjs';

const canary = 'canary-' + 'j3m7c1y9e5';

async function withProject(values, work) {
  const stub = await startStub({values});
  const root = mkdtempSync(join(tmpdir(), 'envsync-run-pull-'));
  execFileSync('git', ['init', '-q'], {cwd: root});
  writeFileSync(join(root, 'envsync.json'), JSON.stringify({targets: [{component: 'app', environment: 'production', root: '.', scope: 'production', schema: 'env.schema.json'}]}));
  writeFileSync(join(root, 'env.schema.json'), JSON.stringify({type: 'object', required: ['APPLICATION_KEY'], properties: {APPLICATION_KEY: {type: 'string', minLength: 4}, ENVSYNC_ACCESS_KEY: {type: 'string'}}}));
  const printEnvironment = [process.execPath, '-e', 'process.stdout.write(JSON.stringify({env: process.env, argv: process.argv}))'];
  const run = (extra = [], env = {ENVSYNC_ACCESS_KEY: accessKey}) => runCli(['run', '--component', 'app', '--environment', 'production', '--pull', '--address', stub.address, '--project', 'billing', ...extra, '--', ...printEnvironment], {cwd: root, env});
  try {
    await work({stub, run});
  } finally {
    await stub.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test('run --pull passes the contract keys to the child and nothing else from the vault', async () => {
  await withProject({APPLICATION_KEY: canary, UNDECLARED: 'other', 'a.b': 'dotted'}, async ({run, stub}) => {
    const result = await run();
    assert.equal(result.status, 0, result.stderr);
    const {env} = JSON.parse(result.stdout);
    assert.equal(env.APPLICATION_KEY, canary);
    assert.equal(env.UNDECLARED, undefined);
    assert.equal(env['a.b'], undefined);
    assert.deepEqual(stub.requests.map(request => request.method + ' ' + request.path), ['GET /v1/projects/billing/environments/production/values?format=json']);
  });
});

test('run --pull does not expose the access key to the child, even when the contract names it', async () => {
  await withProject({APPLICATION_KEY: canary, ENVSYNC_ACCESS_KEY: 'stored-' + canary}, async ({run}) => {
    const named = await run();
    assert.equal(named.status, 1);
    assert.match(named.stdout, /unsafe-process-environment/);
    assert(!named.stdout.includes(accessKey));
  });
  await withProject({APPLICATION_KEY: canary}, async ({run}) => {
    const result = await run();
    assert.equal(result.status, 0, result.stderr);
    assert(!result.stdout.includes(accessKey), 'the key reached the child');
    assert(!result.stdout.includes('ENVSYNC_ACCESS_KEY'), 'the key\'s name reached the child');
  });
});

test('run --pull validates before running, and neither the child nor any message gets the value', async () => {
  await withProject({APPLICATION_KEY: 'x'}, async ({run}) => {
    const result = await run();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /invalid-value/);
    assert(!result.stdout.includes('"env"'), 'the child ran');
  });
  await withProject({OTHER: canary}, async ({run}) => {
    const result = await run();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /missing-required/);
    assert(!(result.stdout + result.stderr).includes(canary));
    const nokey = await run([], {});
    assert.equal(nokey.status, 2);
    assert.match(nokey.stderr, /ENVSYNC_ACCESS_KEY/);
    const both = await run(['--dotenv', '-']);
    assert.match(both.stderr, /not both/);
  });
});
