import assert from 'node:assert/strict';
import test from 'node:test';
import {formatDotenv, quoteDotenv} from '../src/dotenv.mjs';
import {parseDotenv} from '../src/policy.mjs';

const awkward = ['plain', '', ' padded ', 'a#b', 'say "hi"', 'back\\slash', '$HOME and ${X} and $(date)', 'two\nlines\r\nand\ttab', "it's", '`tick`', 'ünïcödé 日本', 'a=b', 'trailing \\', '\\n literally'];

test('every awkward value reads back unchanged through the existing dotenv reader', () => {
  const entries = awkward.map((value, index) => ['KEY_' + index, value]);
  const {values, findings} = parseDotenv(formatDotenv(entries));
  assert.deepEqual(findings, []);
  assert.deepEqual([...values], entries);
});

test('a line is the name, an equals sign and one quoted value, and the file ends in a newline', () => {
  assert.equal(formatDotenv([['A', '1'], ['B', 'x\ny']]), 'A="1"\nB="x\\ny"\n');
  assert.equal(formatDotenv([]), '');
  // A value with a dollar sign is single-quoted, because Node's and other loaders' double quotes do not read `\$`.
  assert.equal(quoteDotenv('$X'), "'$X'");
});

test('names with dots and hyphens and values with line separators read back unchanged', () => {
  const entries = [['spring.datasource.url', 'jdbc:x'], ['MY-KEY', 'v'], ['U', 'a\u2028b\u2029c']];
  const {values, findings} = parseDotenv(formatDotenv(entries));
  assert.deepEqual(findings, []);
  assert.deepEqual([...values], entries);
});
