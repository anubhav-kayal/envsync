import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const requestId = '00fd15a5-7c83-4848-9f77-eb0ec21bd638';

test('provider commands use the configured AWS runner without a Git checkout', {
  skip: process.platform === 'win32' ? 'Executable wrapper uses a POSIX shebang' : false,
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-aws-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const path = join(root, 'aws');
  const config = join(root, 'aws.json');

  writeFileSync(config, JSON.stringify({
    provider: 'aws-secrets-manager', region: 'us-east-1',
    prefix: 'billing/prod/', scope: 'production',
  }));
  writeFileSync(path, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2);',
    'const [service, operation] = args;',
    'if (service !== "secretsmanager") process.exit(9);',
    'const name = "billing/prod/DB_URL";',
    'const option = key => args[args.indexOf(key) + 1];',
    'if (operation === "list-secrets") {',
    '  console.log(JSON.stringify({SecretList: [name]}));',
    '} else if (operation === "describe-secret" && option("--secret-id") === name) {',
    '  console.log(JSON.stringify({Name: name, RotationEnabled: true}));',
    '} else if (operation === "rotate-secret" && option("--secret-id") === name) {',
    '  console.log(JSON.stringify({Name: name, VersionId: option("--client-request-token")}));',
    '} else {',
    '  process.exit(9);',
    '}',
  ].join('\n') + '\n', {mode: 0o700});

  function invoke(...args) {
    return spawnSync(process.execPath, [cli, ...args, '--config-does-not-leak'], {
      cwd: root, encoding: 'utf8', env: {...process.env, ENVSYNC_AWS: path},
    });
  }

  const valid = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: root, encoding: 'utf8', env: {...process.env, ENVSYNC_AWS: path},
  });
  const inventory = valid('inventory', '--config', config);
  assert.equal(inventory.status, 0, inventory.stderr);
  assert.deepEqual(JSON.parse(inventory.stdout).keys, ['DB_URL']);
  const base = ['rotate', 'DB_URL', '--provider-config', config, '--json'];
  assert.equal(JSON.parse(valid(...base).stdout).status, 'planned');
  assert.equal(JSON.parse(valid(...base, '--apply', '--request-id', requestId).stdout).status, 'requested');
  assert.equal(valid(...base, '--apply').status, 2);
  const malformed = invoke(...base);
  assert.equal(malformed.status, 2);
  assert(!malformed.stderr.includes('config-does-not-leak'));
});
