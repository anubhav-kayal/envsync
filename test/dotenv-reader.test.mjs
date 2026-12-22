import assert from 'node:assert/strict';
import test from 'node:test';
import {formatDotenv, parseDotenv} from '../src/dotenv.mjs';
import * as policy from '../src/policy.mjs';

test('the reader is shared: policy.mjs serves the same function', () => {
  assert.equal(policy.parseDotenv, parseDotenv);
});

test('a quoted value reads over several lines, in single or double quotes', () => {
  const {values, findings} = parseDotenv('A="line one\n  line two  \nline three"\nB=\'x\ny\'  # note\nC=plain\n');
  assert.deepEqual(findings, []);
  assert.deepEqual([...values], [['A', 'line one\n  line two  \nline three'], ['B', 'x\ny'], ['C', 'plain']]);
});

test('every exported value reads back unchanged, including multi-line text and a lone quote', () => {
  const entries = ['a\nb', 'say "hi"\n"', "it's\n", '\n\n', ' lead\ttab ', 'x#y', '${HOME}\n$(id)'].map((value, index) => ['K' + index, value]);
  const {values, findings} = parseDotenv(formatDotenv(entries));
  assert.deepEqual(findings, []);
  assert.deepEqual([...values], entries);
});

test('a multi-line value written by hand with raw line breaks reads back as it is', () => {
  const key = '-----BEGIN KEY-----\nabc\n-----END KEY-----';
  assert.equal(parseDotenv('PEM="' + key + '"\nNEXT=1').values.get('PEM'), key);
  assert.equal(parseDotenv('PEM="' + key + '"\nNEXT=1').values.get('NEXT'), '1');
});

test('an unclosed quote is reported at its own line and the following lines still read', () => {
  const {values, findings} = parseDotenv('A="open\nB=2\n');
  assert.deepEqual(findings, [{rule: 'unsupported-dotenv-line', key: 'A', line: 1}]);
  assert.deepEqual([...values], [['B', '2']]);
});

test('an unquoted # that no space separates is flagged only when asked, and a spaced comment is not', () => {
  const text = 'A=pa#ss\nB=value # comment\nC="in#quotes"\nD=#x\nE=plain\n';
  assert.deepEqual(parseDotenv(text).findings, []);
  assert.deepEqual(parseDotenv(text, {flagHash: true}).findings, [
    {rule: 'unquoted-hash', key: 'A', line: 1},
    {rule: 'unquoted-hash', key: 'D', line: 4},
  ]);
});

test('line numbers count from the line where a multi-line value starts', () => {
  const {findings} = parseDotenv('A="x\ny"\nA=2\nB=$HOME\n');
  assert.deepEqual(findings, [{rule: 'duplicate-key', key: 'A', line: 3}, {rule: 'unsupported-dotenv-line', key: 'B', line: 4}]);
});

test('a backtick value is read literally only when the caller opts in, and validate --dotenv does not', () => {
  const text = 'A=`x "y" $Z`\n';
  assert.equal(parseDotenv(text).values.size, 0);
  assert.deepEqual(parseDotenv(text).findings, [{rule: 'unsupported-dotenv-line', key: 'A', line: 1}]);
  assert.deepEqual([...parseDotenv(text, {backticks: true}).values], [['A', 'x "y" $Z']]);
});
