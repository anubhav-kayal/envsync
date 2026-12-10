import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {scan} from '../src/scan.mjs';

const available = spawnSync(process.env.ENVSYNC_JAVA ?? 'java', ['--version']).status === 0;

test('Java scanner identifies literal and dynamic getenv calls without executing source', {skip: !available}, () => {
  const files = new Map([
    ['App.java', [
      'class App {',
      '  static { throw new RuntimeException("do not execute"); }',
      '  String port = System.getenv("PORT");',
      '  String read(String key) { return java.lang.System.getenv(key); }',
      '  // System.getenv("COMMENT")',
      '}',
    ].join('\n')],
    ['Invalid.java', 'class {'],
  ]);
  const report = scan({files: [...files.keys()], read: file => files.get(file)});
  assert.deepEqual(report.references.map(ref => [ref.key, ref.confidence]), [
    ['PORT', 'inferred'], [undefined, 'unresolved'],
  ]);
  assert.deepEqual(report.skipped, [{file: 'Invalid.java', reason: 'java-syntax-or-parser-limit'}]);
});

test('Java helper failures report coverage while leaving other scanners available', () => {
  const previous = process.env.ENVSYNC_JAVA;
  process.env.ENVSYNC_JAVA = 'envsync-no-such-java-0645';
  try {
    const result = scan({
      files: ['App.java', 'index.js'],
      read: file => file.endsWith('.java') ? 'class App {}' : 'const port = process.env.PORT;',
    });
    assert.deepEqual(result.skipped, [{file: 'App.java', reason: 'java-unavailable'}]);
    assert.equal(result.references[0].key, 'PORT');
  } finally {
    if (previous === undefined) delete process.env.ENVSYNC_JAVA;
    else process.env.ENVSYNC_JAVA = previous;
  }
});

test('Spring Value placeholders use the literal key and exclude the configured default', {skip: !available}, () => {
  const source = [
    'import org.springframework.beans.factory.annotation.Value;',
    'class Config {',
    '  @Value("${JWT_SECRET:synthetic-canary}") String secret;',
    '  @Value("${db.qualified}") String qualified;',
    '}',
  ].join('\n');
  const report = scan({files: ['Config.java'], read: () => source});
  assert.equal(report.references[0].runtime, 'spring');
  assert.equal(report.references[0].key, 'JWT_SECRET');
  assert.equal(report.references.length, 1);
  assert(!JSON.stringify(report).includes('synthetic-canary'));
});
