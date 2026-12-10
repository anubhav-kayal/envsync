import assert from 'node:assert/strict';
import test from 'node:test';
import {readGitBlobs} from '../src/git-blobs.mjs';

const sample = Buffer.from('é\nα');
const descriptors = [{id: 'a'.repeat(40), size: sample.length}, {id: 'b'.repeat(40), size: 0}];

test('ordered Git batches decode byte lengths, newlines, and duplicate reads', () => {
  const results = readGitBlobs([...descriptors, descriptors[0]], (_file, args, options) => {
    assert.deepEqual(args, ['cat-file', '--batch']);
    assert.equal(options.input, descriptors.map(blob => blob.id + '\n').join(''));
    return Buffer.concat([
      Buffer.from(descriptors[0].id + ' blob ' + sample.length + '\n'),
      sample, Buffer.from('\n' + descriptors[1].id + ' blob 0\n\n'),
    ]);
  });
  assert.equal(results.get(descriptors[0].id), sample.toString());
  assert.equal(results.get(descriptors[1].id), '');
  assert.equal(results.size, 2);
});

test('Git batch response is rejected when framing fails', () => {
  const [item] = descriptors;
  assert.throws(() => readGitBlobs([item], () => Buffer.from(item.id + ' missing\n')), /header/);
  assert.throws(() => readGitBlobs([item], () => Buffer.from(item.id + ' blob ' + item.size + '\nX')), /Truncated/);
  assert.throws(() => readGitBlobs([{id: '--help', size: 0}], () => assert.fail()), /descriptor/);
});

test('Git batch count stays bounded for empty objects', () => {
  const blobs = Array.from({length: 513}, (_, i) => ({id: i.toString(16).padStart(40, '0'), size: 0}));
  let calls = 0;
  const result = readGitBlobs(blobs, (_file, _args, {input}) => {
    calls++;
    return Buffer.from(input.trimEnd().split('\n').map(id => id + ' blob 0\n\n').join(''));
  });
  assert.equal(calls, 2);
  assert.equal(result.size, blobs.length);
});
