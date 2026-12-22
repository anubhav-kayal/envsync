import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseEnv} from 'node:util';
import {entryBytes, maxEnvironmentBytes} from '../src/vault-limits.mjs';
import {accessKey, runCli, startStub} from './lib/vault-stub.mjs';

const canary = 'canary-' + 'w4n8d2s6h0';

async function withStub(options, work) {
  const stub = await startStub(options);
  const directory = mkdtempSync(join(tmpdir(), 'envsync-pull-'));
  const pull = (...extra) => runCli(['pull', '--address', stub.address, '--project', 'billing', '--environment', 'production', ...extra], {env: {ENVSYNC_ACCESS_KEY: accessKey}, cwd: directory});
  try {
    await work({stub, directory, pull});
  } finally {
    await stub.close();
    rmSync(directory, {recursive: true, force: true});
  }
}

test('pull writes dotenv to standard output, and nothing else goes there', async () => {
  await withStub({values: {DATABASE_URL: canary, NOTE: 'say "hi" $HOME'}}, async ({pull}) => {
    const result = await pull();
    assert.equal(result.status, 0);
    assert.deepEqual({...parseEnv(result.stdout)}, {DATABASE_URL: canary, NOTE: 'say "hi" $HOME'});
    assert.equal(result.stderr, '');
  });
});

test('pull --out makes a new owner-only file and prints no value', async () => {
  await withStub({values: {DATABASE_URL: canary}}, async ({pull, directory}) => {
    const file = join(directory, '.env');
    const result = await pull('--out', file);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert(!result.stderr.includes(canary));
    // Windows has no owner-only mode bits; there the file is still new and never overwritten.
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual({...parseEnv(readFileSync(file, 'utf8'))}, {DATABASE_URL: canary});
  });
});

test('pull refuses to overwrite a file or write through a link, and leaves what was there', async () => {
  await withStub({values: {DATABASE_URL: canary}}, async ({pull, directory}) => {
    const file = join(directory, '.env');
    writeFileSync(file, 'KEEP=1\n');
    const refused = await pull('--out', file);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /Refusing to overwrite/);
    assert.equal(readFileSync(file, 'utf8'), 'KEEP=1\n');
    const target = join(directory, 'target.env');
    // Windows may refuse to make links without extra rights; where it allows them, a dangling one is refused too.
    let linked = true;
    try { symlinkSync(target, join(directory, 'link.env')); } catch (error) { if (error?.code !== 'EPERM') throw error; linked = false; }
    if (linked) {
      assert.equal((await pull('--out', join(directory, 'link.env'))).status, 2);
      assert.equal(existsSync(target), false);
    }
    assert(![refused.stderr].join('').includes(canary));
  });
});

test('pull accepts an environment at the size limit', async () => {
  const values = {};
  let used = 1;
  for (let index = 0; used + entryBytes('KEY_' + index, 'x'.repeat(32768)) <= maxEnvironmentBytes; index++) {
    values['KEY_' + index] = 'x'.repeat(32768);
    used += entryBytes('KEY_' + index, values['KEY_' + index]);
  }
  values.LAST = 'y'.repeat(maxEnvironmentBytes - used - entryBytes('LAST', ''));
  await withStub({values}, async ({pull, directory}) => {
    const file = join(directory, 'full.env');
    const result = await pull('--out', file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(Object.keys(parseEnv(readFileSync(file, 'utf8'))).length, Object.keys(values).length);
  });
});

test('pull names a value that Node would read changed, and every error is value-free', async () => {
  await withStub({values: {CRLF: 'a\r\nb ' + canary}}, async ({pull, directory}) => {
    const result = await pull();
    assert.equal(result.status, 0);
    assert.match(result.stderr, /CRLF/);
    assert(!result.stderr.includes(canary));
    const wrongKey = await runCli(['pull', '--address', 'http://127.0.0.1:1', '--project', 'billing', '--environment', 'production'], {env: {ENVSYNC_ACCESS_KEY: canary}});
    assert.equal(wrongKey.status, 2);
    assert(!wrongKey.stderr.includes(canary) && !wrongKey.stdout.includes(canary));
    const noKey = await runCli(['pull', '--address', 'http://127.0.0.1:1', '--project', 'billing', '--environment', 'production'], {cwd: directory});
    assert.match(noKey.stderr, /ENVSYNC_ACCESS_KEY/);
    const refused = await runCli(['pull', '--address', 'http://127.0.0.1:1', '--project', 'billing', '--environment', 'production'], {env: {ENVSYNC_ACCESS_KEY: 'wrong'}});
    assert.equal(refused.status, 2);
  });
});

test('a write that fails partway removes the partial file and says so', async () => {
  const {writeNewFile} = await import('../src/vault-client.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'envsync-partial-'));
  try {
    const file = join(directory, '.env');
    let calls = 0;
    const failing = (descriptor, bytes, offset) => {
      if (calls++) throw Object.assign(new Error('ENOSPC'), {code: 'ENOSPC'});
      return 3;
    };
    assert.throws(() => writeNewFile(file, 'KEY="' + canary + '"\n', failing), /completely, so it was removed/);
    assert.equal(existsSync(file), false);
    writeNewFile(file, 'A=1\n');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\n');
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('pull warns, without a value, when the file holds a backtick that a shell would run', async () => {
  const hostile = "'x';echo PWNED >&2;'$'" + canary;
  await withStub({values: {PLAIN: 'ok', HOSTILE: '`id`' + canary, QUOTED: hostile}}, async ({pull}) => {
    const result = await pull();
    assert.equal(result.status, 0);
    assert.match(result.stderr, /backtick/);
    assert(!result.stderr.includes(canary) && !result.stderr.includes('PWNED'));
  });
  await withStub({values: {PLAIN: 'ok'}}, async ({pull}) => assert.doesNotMatch((await pull()).stderr, /backtick/));
});
