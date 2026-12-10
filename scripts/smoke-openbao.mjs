import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const [, , configFile, existingKey] = process.argv;
const listToken = process.env.ENVSYNC_PROVIDER_TOKEN;
const historyToken = process.env.ENVSYNC_HISTORY_TOKEN;
if (!configFile || !existingKey || !listToken || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(existingKey)) {
  throw new Error('Usage: node scripts/smoke-openbao.mjs CONFIG EXISTING_KEY with ENVSYNC_PROVIDER_TOKEN set.');
}
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const metadataTokenEnvironment = token => ({...process.env, ENVSYNC_PROVIDER_TOKEN: token});
function command(token, args, expectedStatus) {
  try {
    const output = execFileSync(process.execPath, ['--', cli, ...args], {
      env: metadataTokenEnvironment(token), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    if (expectedStatus !== 0) throw new Error('An operation requiring a separate permission unexpectedly succeeded.');
    return JSON.parse(output);
  } catch (error) {
    if (error.status === expectedStatus && expectedStatus !== 0) return;
    throw new Error('Unexpected EnvSync command result.');
  }
}

const snapshot = command(listToken, ['inventory', '--config', configFile], 0);
assert.equal(snapshot.scope, config.scope);
assert.equal(snapshot.complete, true);
assert(snapshot.keys.includes(existingKey), 'The known test key did not appear in the inventory.');

async function checkDataDenied(token) {
  const address = new URL(config.address);
  assert.equal(address.protocol, 'https:');
  const url = new URL(
    address.pathname.replace(/\/$/, '') + '/v1/' + [config.mount, 'data', ...config.prefix.split('/'), existingKey]
      .map(encodeURIComponent).join('/'), address.origin,
  );
  const response = await fetch(url, {
    headers: {'X-Vault-Token': token},
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  assert.equal(response.status, 403, 'The test credential should lack data read permission.');
}

await checkDataDenied(listToken);
command(listToken, ['history', existingKey, '--provider-config', configFile, '--json'], 2);

if (historyToken) {
  const history = command(historyToken, ['history', existingKey, '--provider-config', configFile, '--json'], 0);
  assert.equal(history.key, existingKey);
  assert.equal(history.scope, config.scope);
  assert(history.versions.some(version => version.version === history.currentVersion));
  await checkDataDenied(historyToken);
}

console.log(historyToken
  ? 'OpenBao inventory and history work with distinct credentials. Both are denied value reads.'
  : 'OpenBao inventory works and the collector is denied version metadata and value reads.');
