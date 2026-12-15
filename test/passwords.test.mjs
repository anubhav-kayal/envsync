import assert from 'node:assert/strict';
import {scrypt} from 'node:crypto';
import test from 'node:test';
import {checkPassword, createPasswordHasher, PasswordBusy, PasswordRejected} from '../src/server/passwords.mjs';

/** A stand-in for scrypt that the test releases by hand, so concurrency can be observed. */
function gated() {
  const state = {active: 0, peak: 0, started: 0, release: []};
  const derive = (password, salt, length) => new Promise(resolve => {
    state.active++;
    state.started++;
    state.peak = Math.max(state.peak, state.active);
    state.release.push(() => { state.active--; resolve(Buffer.alloc(length, password.length)); });
  });
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
  return {state, derive, settle};
}

test('a password verifies with the real parameters, a wrong one does not, and the hash names its parameters', async () => {
  const hasher = createPasswordHasher();
  const stored = await hasher.hash('correct horse battery');
  assert.match(stored, /^scrypt\$32768\$8\$3\$[\w-]{22}\$[\w-]{43}$/);
  assert.equal(await hasher.verify('correct horse battery', stored), true);
  assert.equal(await hasher.verify('correct horse batterz', stored), false);
  assert.equal(await hasher.verify('', stored), false);
  assert.notEqual(await hasher.hash('correct horse battery'), stored, 'each hash has its own salt');
  assert.equal(hasher.needsRehash(stored), false);
});

test('Node\'s default memory limit cannot run these parameters, which is why the limit is set', async () => {
  await assert.rejects(new Promise((resolve, reject) => scrypt('x', 'saltsalt', 32, {N: 32768, r: 8, p: 3}, (e, k) => e ? reject(e) : resolve(k))),
    {code: 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS'});
});

test('unknown accounts and unreadable hashes do the same work and answer false', async () => {
  const {state, derive, settle} = gated();
  const hasher = createPasswordHasher({derive, concurrency: 1, queue: 0});
  for (const stored of [null, undefined, '', 'plaintext', 'scrypt$1$1$1$aa$bb', 'scrypt$32768$8$3$AAAAAAAAAAAAAAAAAAAAAA', 'scrypt$1048576$8$3$AAAAAAAAAAAAAAAAAAAAAA$' + 'A'.repeat(43), 'bcrypt$x']) {
    const pending = hasher.verify('some password', stored);
    await settle();
    assert.equal(state.active, 1, 'work was done for ' + String(stored));
    state.release.shift()();
    assert.equal(await pending, false);
  }
  assert.equal(state.started, 8);
});

test('at most two hashes run at once, a short queue waits, and the next caller is turned away', async () => {
  const {state, derive, settle} = gated();
  const hasher = createPasswordHasher({derive});
  const calls = Array.from({length: 6}, (_, index) => hasher.hash('password number ' + index));
  await settle();
  assert.deepEqual(hasher.busy, {running: 2, waiting: 4});
  await assert.rejects(hasher.hash('one too many'), PasswordBusy);
  await assert.rejects(hasher.verify('one too many', null), PasswordBusy);
  assert.equal(state.active, 2);
  while (state.release.length) {
    state.release.shift()();
    await settle();
  }
  assert.equal((await Promise.all(calls)).length, 6);
  assert.equal(state.peak, 2, 'never more than two at a time');
  assert.deepEqual(hasher.busy, {running: 0, waiting: 0});
  const again = hasher.hash('after the rush');
  await settle();
  state.release.shift()();
  assert.ok(await again, 'the queue is usable again');
});

test('a failing derivation frees its place', async () => {
  let fail = true;
  const hasher = createPasswordHasher({concurrency: 1, queue: 0, derive: async (password, salt, length) => {
    if (fail) throw new Error('boom');
    return Buffer.alloc(length);
  }});
  await assert.rejects(hasher.hash('a password long enough'), /boom/);
  fail = false;
  assert.ok(await hasher.hash('a password long enough'));
  assert.deepEqual(hasher.busy, {running: 0, waiting: 0});
});

test('weaker stored parameters are accepted but flagged for replacement, and costlier ones are not run', async () => {
  const hasher = createPasswordHasher();
  const {scryptSync} = await import('node:crypto');
  const salt = Buffer.from('0123456789abcdef');
  const key = scryptSync('older password!', salt, 32, {N: 16384, r: 8, p: 1});
  const weak = ['scrypt', 16384, 8, 1, salt.toString('base64url'), key.toString('base64url')].join('$');
  assert.equal(await hasher.verify('older password!', weak), true);
  assert.equal(hasher.needsRehash(weak), true);
  const costly = ['scrypt', 2 ** 22, 8, 3, salt.toString('base64url'), key.toString('base64url')].join('$');
  assert.equal(await hasher.verify('older password!', costly), false);
});

test('equivalent Unicode spellings of one password match', async () => {
  const hasher = createPasswordHasher();
  const stored = await hasher.hash('café au lait 2026');
  assert.equal(await hasher.verify('café au lait 2026', stored), true);
});

test('a new password needs 12 characters and at most 256 bytes', () => {
  assert.equal(checkPassword('twelve chars'), 'twelve chars');
  for (const bad of ['short', '', undefined, 12345678901234, 'x'.repeat(257), 'é'.repeat(129)]) {
    assert.throws(() => checkPassword(bad), PasswordRejected, String(bad));
  }
  assert.doesNotThrow(() => checkPassword('x'.repeat(256)));
});
