import {EnvSyncError} from './errors.mjs';
import {execFileSync} from 'node:child_process';

const maxBatchBytes = 4 * 1024 * 1024;

function decode(output, blobs) {
  let offset = 0;
  const values = new Map();
  for (const {id, size} of blobs) {
    const lineEnd = output.indexOf(10, offset);
    if (lineEnd < 0) throw new EnvSyncError('Invalid Git blob response.');
    const header = output.toString('ascii', offset, lineEnd);
    if (header !== id + ' blob ' + size) throw new EnvSyncError('Invalid Git blob header.');
    const start = lineEnd + 1;
    const end = start + size;
    if (end >= output.length || output[end] !== 10) throw new EnvSyncError('Truncated Git blob.');
    values.set(id, output.toString('utf8', start, end));
    offset = end + 1;
  }
  if (offset !== output.length) throw new EnvSyncError('Unexpected Git blob response.');
  return values;
}

export function readGitBlobs(blobs, execute = execFileSync) {
  const blobsById = new Map(blobs.map(blob => [blob.id, blob]));
  const result = new Map();
  let batch = [];
  let bytes = 0;

  function flush() {
    if (!batch.length) return;
    const response = execute('git', ['cat-file', '--batch'], {
      input: batch.map(blob => blob.id + '\n').join(''),
      maxBuffer: maxBatchBytes + 65536, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
    });
    for (const [id, content] of decode(response, batch)) result.set(id, content);
    batch = [];
    bytes = 0;
  }

  for (const blob of blobsById.values()) {
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(blob.id)
      || !Number.isSafeInteger(blob.size) || blob.size < 0 || blob.size > maxBatchBytes) {
      throw new EnvSyncError('Invalid Git blob descriptor.');
    }
    if (batch.length >= 512 || bytes + blob.size > maxBatchBytes) flush();
    batch.push(blob);
    bytes += blob.size;
  }
  flush();
  return result;
}
