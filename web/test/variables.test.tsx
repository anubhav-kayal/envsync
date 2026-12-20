import './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {VariableRow} from '../src/types';
import {inOrder, reasonText, verdictOf} from '../src/variables';
import {variables} from '../test-support/project';

const rows = variables.items as unknown as VariableRow[];

test('the verdict names where a variable is missing and who requires it, or why it is unknown, or what is not checked', () => {
  const environments = ['development', 'staging', 'production'];
  assert.deepEqual(verdictOf(rows[0]!, environments), {kind: 'miss', text: 'Missing in production. Required by billing/production.'});
  assert.deepEqual(verdictOf(rows[1]!, environments), {kind: 'unk', text: 'Unknown in production: no inventory has been published for this scope.'});
  assert.equal(verdictOf(rows[2]!, environments).kind, 'ok');
  const gap = {...rows[2]!, cells: {...rows[2]!.cells, staging: null}};
  assert.match(verdictOf(gap, environments).text, /Nothing checks it in staging/);
  assert.match(verdictOf({...rows[2]!, state: 'untracked', cells: {}}, environments).text, /No check covers this name/);
});

test('environments are listed development, staging, production, then the rest by name, and a reason is a sentence', () => {
  assert.deepEqual(inOrder(['production', 'qa', 'development', 'staging', 'demo']), ['development', 'staging', 'production', 'demo', 'qa']);
  assert.equal(reasonText('older-cli'), 'published by an older EnvSync CLI');
  assert.equal(reasonText('something-new'), 'the evidence does not say');
});
