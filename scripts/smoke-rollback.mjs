import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [, , config, key, source, current] = process.argv;
if (!config || !key || !source || !current || !process.env.ENVSYNC_PROVIDER_TOKEN
    || !process.env.ENVSYNC_OPERATION_TOKEN) {
  throw new Error('Usage: node scripts/smoke-rollback.mjs CONFIG KEY HISTORICAL_VERSION CURRENT_VERSION');
}
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const common = ['--provider-config', config, '--json'];
function invoke(args, expectedStatus) {
  const result = spawnSync(process.execPath, ['--', cli, ...args], {encoding: 'utf8', timeout: 15000});
  if (result.status !== expectedStatus) throw new Error('Unexpected CLI result.');
  return expectedStatus === 0 ? JSON.parse(result.stdout) : null;
}
function history() {
  return invoke(['history', key, ...common], 0);
}

const args = ['rollback', key, '--version', source, '--expect-current', current, ...common];
assert.equal(history().currentVersion, Number(current));
const planned = invoke(args, 0);
assert.equal(planned.status, 'planned');
assert.equal(history().currentVersion, Number(current));

const applied = invoke([...args, '--apply'], 0);
assert.deepEqual(Object.keys(applied).sort(),
  ['expectedCurrent', 'key', 'newVersion', 'scope', 'sourceVersion', 'status']);
assert.equal(applied.status, 'applied');
assert.equal(applied.newVersion, Number(current) + 1);
assert.equal(history().currentVersion, applied.newVersion);
invoke([...args, '--apply'], 2);
assert.equal(history().currentVersion, applied.newVersion);
console.log('Live rollback planned without writing, created one new version, and rejected a stale retry.');
