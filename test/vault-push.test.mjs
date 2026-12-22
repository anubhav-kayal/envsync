import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {EnvSyncError} from '../src/errors.mjs';
import {pushEntries, pushPlan, readNames, saveValues} from '../src/vault-client.mjs';
import {accessKey, runCli, startStub} from './lib/vault-stub.mjs';

const canary = 'canary-' + 'b8r2v6t0z4';

async function withStub(options, work) {
  const stub = await startStub(options);
  const directory = mkdtempSync(join(tmpdir(), 'envsync-push-'));
  const push = (text, ...extra) => {
    const file = join(directory, 'in.env');
    writeFileSync(file, text);
    return runCli(['push', '--address', stub.address, '--project', 'billing', '--environment', 'production', '--file', file, ...extra], {env: {ENVSYNC_ACCESS_KEY: accessKey}});
  };
  try {
    await work({stub, push});
  } finally {
    await stub.close();
    rmSync(directory, {recursive: true, force: true});
  }
}

test('push without --apply changes nothing, and says which names it would add and overwrite', async () => {
  await withStub({values: {OLD: 'one', KEEP: 'two'}}, async ({stub, push}) => {
    const result = await push('OLD="' + canary + '"\nNEW_ONE=x\n');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 to add, 1 to overwrite, 1 stored name\(s\)/);
    assert.match(result.stdout, /add {8}NEW_ONE/);
    assert.match(result.stdout, /overwrite {2}OLD/);
    assert(!(result.stdout + result.stderr).includes(canary));
    assert.deepEqual([...stub.state.values], [['OLD', 'one'], ['KEEP', 'two']]);
    assert.deepEqual(stub.requests.map(request => request.method), ['GET']);
  });
});

test('push --apply stores the file\'s values against the revision the plan read, and prints no value', async () => {
  await withStub({values: {OLD: 'one'}, revision: 4}, async ({stub, push}) => {
    const result = await push('OLD="' + canary + '"\nNEW_ONE=x\n', '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert(!(result.stdout + result.stderr).includes(canary));
    assert.deepEqual([...stub.state.values], [['OLD', canary], ['NEW_ONE', 'x']]);
    const save = stub.requests.find(request => request.method === 'PATCH');
    assert.equal(save?.ifMatch, '"4"');
    assert.match(result.stdout, /revision 5/);
  });
});

test('push stops on ambiguous lines, names them without their values, and stores nothing', async () => {
  await withStub({values: {OLD: 'one'}}, async ({stub, push}) => {
    const result = await push('GOOD=1\nCUT=ab#' + canary + '\nTWICE=1\nTWICE=2\nBROKEN="' + canary + '\nSHELL=$' + canary + '\n', '--apply');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /line 2 \(unquoted-hash, CUT\)/);
    assert.match(result.stderr, /line 4 \(duplicate-key, TWICE\)/);
    assert(!(result.stdout + result.stderr).includes(canary));
    assert.deepEqual(stub.requests, []);
    assert.deepEqual([...stub.state.values], [['OLD', 'one']]);
  });
});

test('a save over a changed revision stores nothing, and the file is checked before the server is asked', async () => {
  const stale = await startStub({values: {A: '1'}});
  try {
    const where = {address: stale.address, project: 'billing', environment: 'production', key: accessKey};
    assert.deepEqual(await readNames(where), {revision: 1, names: ['A']});
    await assert.rejects(saveValues(where, 0, [['A', canary]]), error => error instanceof EnvSyncError && /changed after the plan/.test(error.message) && !error.message.includes(canary));
    assert.deepEqual([...stale.state.values], [['A', '1']]);
  } finally {
    await stale.close();
  }
  assert.throws(() => pushEntries(''), /holds no variables/);
  assert.throws(() => pushEntries('A=' + 'x'.repeat(32769)), error => /A: a value is up to 32768/.test(error.message));
  assert.throws(() => pushEntries('a b=1\n'), /ambiguous/);
  assert.deepEqual(pushEntries('A=1\nB="two words"\n'), [['A', '1'], ['B', 'two words']]);
  assert.deepEqual(pushPlan(['A', 'Z'], [['A', '1'], ['B', '2']]), {add: ['B'], overwrite: ['A'], untouched: 1});
});

test('push reads a backtick value that pull wrote, because the vault writes those', () => {
  assert.deepEqual(pushEntries('A=`it\'s "$HOME"`\n'), [['A', 'it\'s "$HOME"']]);
});
