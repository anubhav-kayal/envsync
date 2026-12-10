import assert from 'node:assert/strict';
import test from 'node:test';
import {formatSection} from '../src/format.mjs';

test('text output aligns columns without quoting rows', () => {
  assert.deepEqual(formatSection('references', [
    {key: 'A', confidence: 'confirmed', file: 'a.js', line: 1, column: 2},
    {confidence: 'unresolved', file: 'b.js', line: 3, column: 4},
  ]), [
    'references (2)',
    '  A  confirmed   a.js:1:2',
    '  -  unresolved  b.js:3:4',
  ]);
  assert.deepEqual(formatSection('skipped', []), ['skipped (0)']);
});

test('text output neutralizes control and direction characters from file names', () => {
  const name = ['a', String.fromCharCode(27), '[2J', String.fromCharCode(10), String.fromCharCode(0x202e), '.js'].join('');
  const output = formatSection('skipped', [{file: name, reason: 'syntax-error'}]);
  assert.equal(output[1], '  a<U+001B>[2J<U+000A><U+202E>.js  syntax-error');
});
