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

const keys = source => scan({files: ['a.ts'], read: () => source}).references.map(ref => ref.key);

test('follows const aliases of the environment object', () => {
  assert.deepEqual(keys('const env = process.env; env.A; env["B"]; const {C} = env;'), ['A', 'B', 'C']);
  assert.deepEqual(keys('const {env} = process; env.A;'), ['A']);
  assert.deepEqual(keys('const {env: e} = process; const f = e; f.A;'), ['A']);
  assert.deepEqual(keys('const {env: {A, B: renamed}} = process;'), ['A', 'B']);
});

test('reports an alias as unresolved when its keys cannot be followed', () => {
  for (const source of [
    'const env = process.env; send(env);',
    'const env = process.env; const wrapper = {env};',
    'const env = process.env; export {env as config};',
    'export const env = process.env;',
    'let env = process.env;',
    'let {env} = process;',
  ]) assert.deepEqual(keys(source), [undefined], source);
});

test('ignores shadowed and unrelated names that look like aliases', () => {
  assert.deepEqual(keys('const env = process.env; function f(env) { return env.NO; }'), []);
  assert.deepEqual(keys('function f(process) { const {env} = process; return env.NO; }'), []);
  assert.deepEqual(keys('const env = {}; env.NO;'), []);
});
