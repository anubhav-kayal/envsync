import assert from 'node:assert/strict';
import test from 'node:test';
import {handoffLink, maxHandoffBytes, openHandoff, parseHandoffLink, sealHandoff} from '../src/envelope.mjs';

const canary = 'canary-' + 'p7k2m9x4q1';

test('the sealed payload holds neither the text nor the key, and the key opens it', async () => {
  const {payload, key} = await sealHandoff('DATABASE_URL=' + canary);
  assert.equal(payload.includes(canary) || Buffer.from(payload, 'base64url').toString('latin1').includes(canary), false);
  assert.equal(payload.includes(key), false);
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await openHandoff(payload, key), 'DATABASE_URL=' + canary);
});

test('a second seal of the same text differs, and a wrong key or a changed payload opens nothing', async () => {
  const first = await sealHandoff('same');
  const second = await sealHandoff('same');
  assert.notEqual(first.payload, second.payload);
  await assert.rejects(openHandoff(first.payload, second.key), /could not be opened/);
  const bytes = Buffer.from(first.payload, 'base64url');
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(openHandoff(bytes.toString('base64url'), first.key), /could not be opened/);
  await assert.rejects(openHandoff('', first.key), /could not be opened/);
});

test('text of any script round-trips, and nothing empty or over the limit is sealed', async () => {
  const text = 'ключ=値 \n"quoted" `tick` $x';
  const {payload, key} = await sealHandoff(text);
  assert.equal(await openHandoff(payload, key), text);
  await assert.rejects(sealHandoff(''), /size/);
  await assert.rejects(sealHandoff('x'.repeat(maxHandoffBytes + 1)), /size/);
  assert.equal((await openHandoff(...Object.values(await sealHandoff('x'.repeat(maxHandoffBytes))))).length, maxHandoffBytes);
});

test('a link carries the key only after the hash, and is read back', () => {
  const token = 'hand-' + 'A'.repeat(22);
  const key = 'B'.repeat(43);
  const link = handoffLink('https://envsync.example.test/', token, key);
  assert.equal(new URL(link).pathname + new URL(link).search, '/');
  assert.equal(link.indexOf(key) > link.indexOf('#'), true);
  assert.deepEqual(parseHandoffLink(link), {token, key});
  assert.deepEqual(parseHandoffLink(token + '/' + key), {token, key});
  assert.equal(parseHandoffLink('https://x.test/#/handoff/short/' + key), null);
});
