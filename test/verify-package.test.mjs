import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {verifyPackage} from '../scripts/verify-package.mjs';

test('verifies package contents and rejects a modified artifact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'envsync-checksum-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const archive = join(root, 'release.tgz');
  const contents = 'synthetic archive contents';
  const digest = createHash('sha256').update(contents).digest('hex');
  await writeFile(archive, contents);
  await writeFile(archive + '.sha256', digest + '  release.tgz\n');
  assert.equal(await verifyPackage(archive), true);
  await writeFile(archive, contents + 'changed');
  await assert.rejects(verifyPackage(archive), /did not match/);
});

test('rejects manifests that name other files or contain multiple entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'envsync-manifest-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const archive = join(root, 'release.tgz');
  const checksum = archive + '.sha256';
  const digest = 'a'.repeat(64);
  for (const manifest of [
    digest + '  other.tgz\n',
    digest + '  release.tgz\n' + digest + '  other.tgz\n',
    digest + '  ../release.tgz\n',
  ]) {
    await writeFile(checksum, manifest);
    await assert.rejects(verifyPackage(archive), /does not name/);
  }
});
