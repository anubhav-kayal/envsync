import {createHash, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function verifyPackage(archive, checksum = archive + '.sha256') {
  const manifest = await readFile(checksum, 'utf8');
  const match = /^([a-f0-9]{64})  ([\w.-]+)\r?\n?$/.exec(manifest);
  if (!match || match[2] !== basename(archive)) throw new Error('Checksum does not name the archive.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (!timingSafeEqual(hash.digest(), Buffer.from(match[1], 'hex'))) {
    throw new Error('Package checksum did not match.');
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , archive, checksum] = process.argv;
  if (!archive) {
    console.error('Usage: npm run verify:cli -- ARCHIVE [CHECKSUM]');
    process.exitCode = 2;
  } else {
    try {
      await verifyPackage(archive, checksum);
      console.log('Package checksum verified.');
    } catch {
      console.error('Package checksum verification failed.');
      process.exitCode = 1;
    }
  }
}
