import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {scan} from '../src/scan.mjs';

const launcher = process.platform === 'win32' ? 'py' : 'python3';
const launcherArgs = process.platform === 'win32' ? ['-3', '--version'] : ['--version'];
const available = spawnSync(launcher, launcherArgs).status === 0;

test('scans Python imports and reports only supported environment references', {skip: !available}, () => {
  const files = new Map([
    ['service.py', [
      'import os as host',
      'from os import getenv as read_env, environ',
      'read_env("TOKEN", "synthetic-value")',
      'port = host.environ["PORT"]',
      'config = environ.get("DATABASE_URL")',
      'dynamic = host.getenv(key)',
      'environ["WRITE_ONLY"] = "secret"',
      '# host.getenv("COMMENT")',
      'raise RuntimeError("app code must not run")',
    ].join('\n')],
    ['shadowed.py', 'import os\ndef f(os):\n    return os.getenv("SHADOWED")'],
    ['invalid.py', 'def bad(\n'],
  ]);
  const report = scan({files: [...files.keys()], read: file => files.get(file)});
  assert.deepEqual(report.references.map(ref => [ref.key, ref.confidence]), [
    ['TOKEN', 'inferred'], ['PORT', 'inferred'], ['DATABASE_URL', 'inferred'], [undefined, 'unresolved'],
  ]);
  assert.deepEqual(report.skipped, [{file: 'invalid.py', reason: 'python-syntax-or-parser-limit'}]);
  assert(!JSON.stringify(report).includes('synthetic-value'));
});

test('reports missing Python without breaking other language scanners', () => {
  const prior = process.env.ENVSYNC_PYTHON;
  process.env.ENVSYNC_PYTHON = 'envsync-no-such-python-8cfda';
  try {
    const report = scan({files: ['app.py', 'app.js'], read: file =>
      file === 'app.py' ? 'import os' : 'const port = process.env.PORT'});
    assert.equal(report.references[0].key, 'PORT');
    assert.deepEqual(report.skipped, [{file: 'app.py', reason: 'python-unavailable'}]);
  } finally {
    if (prior === undefined) delete process.env.ENVSYNC_PYTHON;
    else process.env.ENVSYNC_PYTHON = prior;
  }
});
