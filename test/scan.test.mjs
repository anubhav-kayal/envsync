import assert from 'node:assert/strict';
import test from 'node:test';
import {scan} from '../src/scan.mjs';

test('finds supported literal references and records dynamic accesses without values', () => {
  const content = [
    'const variable = process.env.DATABASE_URL;',
    'const token = process.env["TOKEN"];',
    'const { PORT: port, ...rest } = process.env;',
    'const publicKey = import.meta.env.VITE_KEY;',
    'const dynamic = process.env[name];',
    '// process.env.IGNORED',
    'function shadow(process) { return process.env.SHADOWED; }',
    'const value = "synthetic-canary";',
  ].join('\n');
  const result = scan({files: ['src.ts'], read: () => content});
  assert.deepEqual(result.references.map(ref => ref.key), ['DATABASE_URL', 'TOKEN', 'PORT', undefined, 'VITE_KEY', undefined]);
  assert.equal(result.references[0].line, 1);
  assert.equal(result.references[3].confidence, 'unresolved');
  assert.equal(result.references[4].runtime, 'vite');
  assert.equal(JSON.stringify(result).includes('synthetic-canary'), false);
});

test('reports unreadable and invalid source while ignoring generated folders', () => {
  const result = scan({
    files: ['dist/generated.ts', 'broken.ts', 'link.ts'],
    read(file) {
      if (file === 'link.ts') throw new Error();
      assert.equal(file, 'broken.ts');
      return 'const =';
    },
  });
  assert.equal(result.references.length, 0);
  assert.deepEqual(new Set(result.skipped.map(skip => skip.reason)), new Set(['syntax-error', 'unavailable-or-input-limit']));
});

test('accepts ECMAScript and CommonJS module extensions', () => {
  const result = scan({
    files: ['server.cjs', 'server.mts'],
    read: () => 'const env = process["env"]["SERVER_PORT"];',
  });
  assert.deepEqual(result.references.map(ref => ref.key), ['SERVER_PORT', 'SERVER_PORT']);
});
