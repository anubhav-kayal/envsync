import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {scan} from '../src/scan.mjs';

const available = Boolean(process.env.ENVSYNC_GO_PARSER) || spawnSync('go', ['version']).status === 0;

test('Go scanner identifies aliases and excludes locally shadowed selectors', {skip: !available}, () => {
  const files = new Map([
    ['app.go', [
      'package app',
      'import env "os"',
      'func read(key string) {',
      '  env.Getenv("PORT")',
      '  env.LookupEnv(`DATABASE_URL`)',
      '  env.Getenv(key)',
      '}',
      'func shadow(env custom) { env.Getenv("SHADOWED") }',
    ].join('\n')],
    ['broken.go', 'package'],
  ]);
  const report = scan({files: [...files.keys()], read: file => files.get(file)});
  assert.deepEqual(report.references.map(ref => [ref.key, ref.confidence]), [
    ['PORT', 'inferred'], ['DATABASE_URL', 'inferred'], [undefined, 'unresolved'],
  ]);
  assert.deepEqual(report.skipped, [{file: 'broken.go', reason: 'go-syntax-error'}]);
});

test('a missing Go scanner is a coverage gap without losing JS results', () => {
  const previous = process.env.ENVSYNC_GO_PARSER;
  process.env.ENVSYNC_GO_PARSER = 'envsync-no-such-go-helper-30da';
  try {
    const report = scan({
      files: ['app.go', 'index.ts'],
      read: file => file === 'app.go' ? 'package app' : 'const port = process.env.PORT;',
    });
    assert.equal(report.references[0].key, 'PORT');
    assert.deepEqual(report.skipped, [{file: 'app.go', reason: 'go-unavailable'}]);
  } finally {
    if (previous === undefined) delete process.env.ENVSYNC_GO_PARSER;
    else process.env.ENVSYNC_GO_PARSER = previous;
  }
});
