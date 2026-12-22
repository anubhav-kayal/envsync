import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseEnv as nodeParseEnv} from 'node:util';
import {formatDotenv, quoteDotenv} from '../src/dotenv.mjs';
import {parseDotenv} from '../src/policy.mjs';

/** Node's reader returns an object with no prototype, so it is copied to compare. */
const parseEnv = text => ({...nodeParseEnv(text)});

// One value for each way quoteDotenv writes, and the form it should take.
const branches = [
  ['plain', 'abc', '"abc"'],
  ['empty', '', '""'],
  ['padded', '  spaced out  ', '"  spaced out  "'],
  ['hash and equals', 'a#b=c', '"a#b=c"'],
  ['tab', 'a\tb', '"a\tb"'],
  ['a single quote only', "it's", '"it\'s"'],
  ['a backtick only', 'use `x`', '"use `x`"'],
  ['line breaks', 'one\ntwo\n', '"one\\ntwo\\n"'],
  ['non-ASCII and separators', 'ünï 日本 a\u2028b\u2029c', '"ünï 日本 a\u2028b\u2029c"'],
  ['a dollar', '$HOME ${X} $(date)', "'$HOME ${X} $(date)'"],
  ['a double quote', 'say "hi"', `'say "hi"'`],
  ['a backslash', 'C:\\dir\\n', "'C:\\dir\\n'"],
  ['a literal backslash-n', '\\n', "'\\n'"],
  ['specials across lines', 'a "b"\n$c', `'a "b"\n$c'`],
  ['specials and a single quote', `it's "$X"`, '`it\'s "$X"`'],
];

// What no single form carries. parseDotenv reads these back exactly; Node does not.
const unrepresentable = [
  ['a carriage return', 'a\r\nb'],
  ['a single quote, a backtick and a dollar', "it's `x` $Y"],
];

test('every quoting branch is chosen as documented, and every value reads back unchanged through util.parseEnv', () => {
  for (const [label, value, form] of branches) {
    assert.equal(quoteDotenv(value), form, label);
    assert.deepEqual(parseEnv('K=' + form), {K: value}, label + ' through util.parseEnv');
    assert.deepEqual([...parseDotenv('K=' + form, {backticks: true}).values], [['K', value]], label + ' through parseDotenv');
  }
});

test('a whole file of every branch reads back unchanged, with names that carry dots and hyphens', () => {
  const entries = branches.map(([, value], index) => [index % 2 ? 'a.b-' + index : 'KEY_' + index, value]);
  const text = formatDotenv(entries);
  // Node returns the names in its own order, so the order is checked through parseDotenv below.
  assert.deepEqual(parseEnv(text), Object.fromEntries(entries));
  const {values, findings} = parseDotenv(text, {backticks: true});
  assert.deepEqual(findings, []);
  assert.deepEqual([...values], entries);
});

test('node --env-file loads a written file unchanged', () => {
  const directory = mkdtempSync(join(tmpdir(), 'envsync-dotenv-'));
  try {
    const file = join(directory, 'values.env');
    writeFileSync(file, formatDotenv(branches.map(([, value], index) => ['KEY_' + index, value])), {mode: 0o600});
    const script = 'process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("KEY_")))))';
    const result = spawnSync(process.execPath, ['--env-file=' + file, '-e', script], {encoding: 'utf8', env: {PATH: process.env.PATH}});
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), Object.fromEntries(branches.map(([, value], index) => ['KEY_' + index, value])));
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('a value no single form carries stays exact for parseDotenv, and Node reads it changed (the documented limit)', () => {
  for (const [label, value] of unrepresentable) {
    const text = 'K=' + quoteDotenv(value);
    assert.deepEqual([...parseDotenv(text).values], [['K', value]], label);
    assert.notEqual(parseEnv(text).K, value, label + ' is the one Node cannot read back');
  }
});

test('the reader takes a backtick value literally, and reports an unclosed one', () => {
  assert.deepEqual([...parseDotenv('A=`x "y" $Z`\n', {backticks: true}).values], [['A', 'x "y" $Z']]);
  assert.equal(parseDotenv('A=`open\n', {backticks: true}).findings[0]?.rule, 'unsupported-dotenv-line');
});
