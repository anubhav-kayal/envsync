import assert from 'node:assert/strict';
import test from 'node:test';
import {entryBytes, maxEnvironmentBytes, nameShape, portableName} from '../src/vault-limits.mjs';

test('an entry is measured as the JSON it adds to its environment', () => {
  assert.equal(entryBytes('A', 'b'), 3 + 3 + 2);
  assert.equal(entryBytes('K', 'é'), 3 + Buffer.byteLength('"é"') + 2, 'bytes, not characters');
  assert.equal(entryBytes('K', 'line\nbreak'), 3 + 13 + 2, 'escapes count');
  const whole = {A: 'one', B: 'two'};
  assert.equal(Buffer.byteLength(JSON.stringify(whole)), Object.entries(whole).reduce((sum, [k, v]) => sum + entryBytes(k, v), 0) + 1, 'the braces are the one byte over');
  assert.equal(maxEnvironmentBytes, 4 * 1024 * 1024);
});

test('names with a dot or a hyphen are storable and not portable', () => {
  for (const name of ['DATABASE_URL', '_x', 'a.b', 'a-b']) assert.ok(nameShape.test(name), name);
  for (const name of ['1A', '', 'a b', 'a=b', 'x'.repeat(129)]) assert.equal(nameShape.test(name), false, name);
  assert.equal(portableName('DATABASE_URL'), true);
  assert.equal(portableName('a.b'), false);
  assert.equal(portableName('a-b'), false);
});
