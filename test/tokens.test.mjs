import assert from 'node:assert/strict';
import test from 'node:test';
import {keyDigest, keyHint, keyPermissions, newKey, permittedActions, readKeyInput} from '../src/server/tokens.mjs';

test('a key is esk1_ and 43 characters that fit the bearer rule, and each one is new', () => {
  const key = newKey();
  assert.match(key, /^esk1_[A-Za-z0-9_-]{43}$/);
  assert.match(key, /^[a-zA-Z0-9_-]{32,128}$/);
  assert.notEqual(newKey(), key);
});

test('only a well-formed key has a digest, and the digest is not the key', () => {
  const key = newKey();
  assert.match(keyDigest(key), /^[0-9a-f]{64}$/);
  assert.equal(keyDigest(key), keyDigest(key));
  assert.ok(!keyDigest(key).includes(key.slice(5, 15)));
  for (const bad of [undefined, '', 'esk1_short', key + 'x', key.replace('esk1_', 'esk2_'), 'a'.repeat(48)]) assert.equal(keyDigest(bad), null);
});

test('the hint shows the prefix and four characters, never the whole key', () => {
  const key = newKey();
  assert.equal(keyHint(key), key.slice(0, 9));
});

test('each permission opens its own actions, and values are never opened by a report permission', () => {
  assert.deepEqual([...permittedActions(['reports:write'])], ['report.publish']);
  assert.ok(permittedActions(['reports:read']).has('report.read'));
  assert.ok(!permittedActions(['reports:read']).has('values.read'));
  assert.ok(permittedActions(['policy:write']).has('policy.write'));
  assert.deepEqual([...permittedActions(['nothing', 'toString'])], []);
  assert.equal(keyPermissions.length, 6);
});

test('a key body needs a name and permissions, and an expiry within a year or none', () => {
  const now = Date.parse('2026-12-21T10:00:00Z');
  const good = readKeyInput({name: ' CI ', permissions: ['reports:write', 'reports:read']}, now);
  assert.deepEqual(good, {name: 'CI', permissions: ['reports:read', 'reports:write'], expiresAt: null});
  assert.equal(readKeyInput({name: 'CI', permissions: ['reports:read'], expiresAt: '2027-12-21'}, now).expiresAt, '2027-12-21T23:59:59.000Z');
  assert.equal(readKeyInput({name: 'CI', permissions: ['reports:read'], expiresAt: null}, now).expiresAt, null);
  const wrong = input => readKeyInput(input, now).wrong;
  assert.equal(wrong({name: '', permissions: ['reports:read']}), 'name');
  assert.equal(wrong({name: 'CI'}), 'permissions');
  assert.equal(wrong({name: 'CI', permissions: []}), 'permissions');
  assert.equal(wrong({name: 'CI', permissions: ['reports:read', 'reports:read']}), 'permissions');
  assert.equal(wrong({name: 'CI', permissions: ['admin']}), 'permissions');
  assert.equal(wrong({name: 'CI', permissions: ['reports:read'], expiresAt: '2026-12-20'}), 'expires');
  assert.equal(wrong({name: 'CI', permissions: ['reports:read'], expiresAt: '2028-01-05'}), 'expires');
  assert.equal(wrong({name: 'CI', permissions: ['reports:read'], expiresAt: 'tomorrow'}), 'expires');
  assert.equal(wrong({name: 'CI', permissions: ['reports:read'], expiresAt: 5}), 'expires');
  // A service key cannot make handoffs, so it is not given that permission; a personal key can.
  assert.deepEqual(readKeyInput({name: 'CI', permissions: ['handoffs:write']}, now).permissions, ['handoffs:write']);
  assert.equal(readKeyInput({name: 'CI', permissions: ['handoffs:write']}, now, {service: true}).wrong, 'permissions');
  assert.ok(readKeyInput({name: 'CI', permissions: ['reports:read']}, now, {service: true}).permissions);
});
