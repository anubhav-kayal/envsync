import assert from 'node:assert/strict';
import test from 'node:test';
import {readValuesInput, sealContext} from '../src/server/values.mjs';

const wrong = input => /** @type {any} */ (readValuesInput(input)).wrong;

test('a save is names to set, to rename and to remove, each name once', () => {
  assert.deepEqual(readValuesInput({set: {A: '1', 'B.C': ''}, rename: {OLD: 'NEW'}, remove: ['GONE']}),
    {sets: [['A', '1'], ['B.C', '']], renames: [['OLD', 'NEW']], removes: ['GONE']});
  assert.deepEqual(readValuesInput({remove: ['X']}), {sets: [], renames: [], removes: ['X']});
});

test('anything else is refused with the code of the problem', () => {
  assert.equal(wrong({}), 'body');
  assert.equal(wrong({set: {}, rename: {}, remove: []}), 'body', 'nothing to do');
  assert.equal(wrong({set: {A: 1}}), 'value');
  assert.equal(wrong({set: {A: 'x'.repeat(32769)}}), 'value');
  assert.equal(wrong({set: {A: 'a\0b'}}), 'value');
  assert.equal(wrong({set: {'1A': 'x'}}), 'name');
  assert.equal(wrong({set: {'a b': 'x'}}), 'name');
  assert.equal(wrong({rename: {A: 'A'}}), 'name');
  assert.equal(wrong({rename: {A: 5}}), 'name');
  assert.equal(wrong({remove: [1]}), 'name');
  assert.equal(wrong({set: [], remove: []}), 'body');
  assert.equal(wrong({set: {A: 'x'}, extra: {}}), 'body');
  assert.equal(readValuesInput({set: {A: 'x'.repeat(32768)}}).hasOwnProperty('sets'), true, 'the limit itself is allowed');
});

test('a name appearing twice, in any two lists, is refused so the order of the lists never matters', () => {
  assert.equal(wrong({set: {A: '1'}, remove: ['A']}), 'overlap');
  assert.equal(wrong({set: {B: '1'}, rename: {A: 'B'}}), 'overlap');
  assert.equal(wrong({rename: {A: 'B', B: 'C'}}), 'overlap');
  assert.equal(wrong({rename: {A: 'B'}, remove: ['A']}), 'overlap');
  assert.equal(wrong({remove: ['A', 'A']}), 'overlap');
});

test('what a sealed value is bound to is its project, environment and name', () => {
  assert.deepEqual(sealContext('p', 'e', 'N'), {purpose: 'vault-value', scope: 'p', environment: 'e', name: 'N'});
});
