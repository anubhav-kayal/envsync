import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const rawCount = process.argv[2] ?? '5000';
const count = Number(rawCount);
if (!/^\d+$/.test(rawCount) || !Number.isSafeInteger(count) || count < 1 || count > 10000) {
  throw new Error('Choose a fixture size from 1 to 10000.');
}
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'envsync-benchmark-'));

try {
  function run(file, args) {
    const result = spawnSync(file, args, {
      cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.status !== 0) throw new Error('Benchmark fixture or scan failed.');
    return result.stdout;
  }
  const git = (...args) => run('git', args);
  git('init', '-q');
  git('config', 'user.name', 'EnvSync benchmark');
  git('config', 'user.email', 'envsync@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', root + '/no-hooks');
  mkdirSync(join(root, 'src'));
  for (let index = 0; index < count; index++) {
    const source = 'export const key' + index + ' = process.env.KEY_' + index + ';\n';
    writeFileSync(join(root, 'src', 'file-' + index + '.ts'), source);
  }
  git('add', '.');
  git('commit', '-qm', 'Generate scanner benchmark source');
  const started = performance.now();
  const raw = run(process.execPath, ['--', cli, 'scan', '--ref', 'HEAD', '--json']);
  const elapsed = performance.now() - started;
  const report = JSON.parse(raw);
  assert.equal(report.references.length, count);
  assert.deepEqual(report.skipped, []);
  assert.equal(new Set(report.references.map(item => item.key)).size, count);
  console.log(JSON.stringify({
    mode: 'immutable Git revision',
    fileCount: count,
    elapsedMs: Math.round(elapsed),
    referenceCount: report.references.length,
    platform: process.platform,
    architecture: process.arch,
    availableCPUs: availableParallelism(),
    nodeVersion: process.version,
  }, null, 2));
} finally {
  rmSync(root, {recursive: true, force: true});
}
