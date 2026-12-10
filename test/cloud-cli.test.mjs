import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('CLI dispatches Google Cloud and Azure inventories using metadata list commands', {
  skip: process.platform === 'win32' ? 'Executable stubs use a POSIX shebang' : false,
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-cloud-inventory-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const binary = join(root, 'cloud-inventory-cli');
  writeFileSync(binary, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2);',
    'if (args[0] === "secrets" && args[1] === "list" && args.includes("--project=billing-test")) {',
    '  console.log(JSON.stringify([{name: "projects/123/secrets/db-url"}]));',
    '} else if (args[0] === "keyvault" && args[1] === "secret" && args[2] === "list") {',
    '  console.log(JSON.stringify([{id: "https://billing-test.vault.azure.net/secrets/db-url", enabled: true}]));',
    '} else {',
    '  process.exit(9);',
    '}',
  ].join('\n') + '\n', {mode: 0o700});

  const scenarios = [
    {provider: 'gcp-secret-manager', project: 'billing-test'},
    {provider: 'azure-key-vault', vault: 'billing-test'},
  ];
  const config = join(root, 'inventory.json');
  for (const scenario of scenarios) {
    writeFileSync(config, JSON.stringify({...scenario, scope: 'test', mapping: {DATABASE_URL: 'db-url'}}));
    const result = spawnSync(process.execPath, [cli, 'inventory', '--config', config], {
      cwd: root, encoding: 'utf8',
      env: {...process.env, ENVSYNC_GCLOUD: binary, ENVSYNC_AZ: binary},
    });
    assert.equal(result.status, 0, result.stderr);
    const snapshot = JSON.parse(result.stdout);
    assert.equal(snapshot.scope, 'test');
    assert.deepEqual(snapshot.keys, ['DATABASE_URL']);
  }
});
