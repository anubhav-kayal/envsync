import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const example = fileURLToPath(new URL('../examples/billing/', import.meta.url));

function demo(root) {
  const run = (file, args, expected = 0) => {
    const result = spawnSync(file, args, {cwd: root, encoding: 'utf8', timeout: 30000});
    if (result.status !== expected) throw new Error(result.stderr || 'Unexpected command status.');
    return result.stdout.trim();
  };
  const git = (...args) => run('git', args);
  const envsync = (args, expected) => JSON.parse(run(process.execPath, ['--', cli, ...args, '--json'], expected));

  cpSync(example, root, {recursive: true});
  git('init', '-q');
  git('config', 'user.name', 'EnvSync demo');
  git('config', 'user.email', 'envsync@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', root + '/no-hooks');
  git('add', '.');
  git('commit', '-qm', 'Establish the billing configuration contract');
  const base = git('rev-parse', 'HEAD');

  const schemaFile = join(root, 'env.schema.json');
  const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  schema.required.push('PAYMENT_WEBHOOK_SECRET');
  schema.properties.PAYMENT_WEBHOOK_SECRET = {type: 'string', 'x-envsync-sensitive': true};
  writeFileSync(schemaFile, JSON.stringify(schema, null, 2) + '\n');
  const sourceFile = join(root, 'index.js');
  writeFileSync(sourceFile, readFileSync(sourceFile, 'utf8') + 'export const webhook = process.env.PAYMENT_WEBHOOK_SECRET;\n');
  const composeFile = join(root, 'compose.yaml');
  writeFileSync(composeFile, readFileSync(composeFile, 'utf8') + '      PAYMENT_WEBHOOK_SECRET: ${BILLING_WEBHOOK_SECRET}\n');
  git('add', '.');
  git('commit', '-qm', 'Require a webhook signing secret');
  const head = git('rev-parse', 'HEAD');

  const inventoryFile = join(root, 'inventory.json');
  const snapshot = {
    scope: 'production', complete: true, observedAt: new Date().toISOString(), keys: ['BILLING_DATABASE'],
  };
  const review = expected => envsync([
    'guard', '--base', base, '--head', head, '--inventory', inventoryFile, '--block',
  ], expected);
  writeFileSync(inventoryFile, JSON.stringify(snapshot));
  const blocked = review(1);
  assert.deepEqual(blocked.findings.map(item => [item.rule, item.key, item.binding.key]), [
    ['missing-required', 'PAYMENT_WEBHOOK_SECRET', 'BILLING_WEBHOOK_SECRET'],
  ]);

  const trace = envsync(['trace', 'PAYMENT_WEBHOOK_SECRET', '--ref', head]);
  assert.equal(trace.references[0].file, 'index.js');
  console.log('Guard blocked the proposed change.');
  console.log('  Required key: PAYMENT_WEBHOOK_SECRET');
  console.log('  Configured input: BILLING_WEBHOOK_SECRET');
  console.log('  Deployment target: billing/production');
  console.log('  Application reference: index.js:' + trace.references[0].line);

  snapshot.keys.push('BILLING_WEBHOOK_SECRET');
  writeFileSync(inventoryFile, JSON.stringify(snapshot));
  assert.deepEqual(review(0).findings, []);
  console.log('\nGuard passed after the input appeared in the production inventory.');
}

const root = mkdtempSync(join(tmpdir(), 'envsync-cli-demo-'));
try {
  demo(root);
} finally {
  rmSync(root, {recursive: true, force: true});
}
