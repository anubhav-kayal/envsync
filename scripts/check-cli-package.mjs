import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {verifyPackage} from './verify-package.mjs';

const archive = resolve(process.argv[2] ?? 'artifacts/envsync-0.1.0.tgz');
await verifyPackage(archive);
const cli = process.env.npm_execpath;
if (!cli) throw new Error('Run this check with npm run check:cli.');
const root = mkdtempSync(join(tmpdir(), 'envsync-package-'));
const prefix = join(root, 'installation');
const fixture = join(root, 'fixture');
try {
  mkdirSync(fixture);
  execFileSync(process.execPath, [cli, 'install', '--ignore-scripts', '--prefix', prefix, archive], {
    stdio: 'pipe',
  });
  execFileSync('git', ['init', '-q'], {cwd: fixture, stdio: 'pipe'});
  writeFileSync(join(fixture, 'index.js'), 'export const port = process.env.PORT;');
  const installed = join(prefix, 'node_modules', 'envsync', 'src', 'cli.mjs');
  const run = (...args) => execFileSync(process.execPath, ['--', installed, ...args], {
    cwd: fixture, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(run('--help'), /envsync <command>/);
  assert.match(run('doctor', '--help'), /--environment/);
  const initial = JSON.parse(run('doctor', '--json'));
  assert.equal(initial.references[0].key, 'PORT');
  assert.match(run('init'), /Created envsync.json/);
  assert.equal(JSON.parse(run('trace', 'PORT', '--json')).references[0].file, 'index.js');
  const configured = JSON.parse(run('doctor', '--json'));
  assert.deepEqual(configured.findings, []);
  console.log('Installed CLI passed help, discovery, init, trace, and Doctor checks.');
} finally {
  rmSync(root, {recursive: true, force: true});
}
