import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createKeyring, loadKeyring, parseKeyFile, SealError} from '../src/server/keyring.mjs';
import {ConfigError} from '../src/server/migrations.mjs';

const key = () => randomBytes(32).toString('base64');
const ring = (names = ['k1', 'k2'], active = 'k2') => createKeyring(parseKeyFile({active, keys: Object.fromEntries(names.map(name => [name, key()]))}));
const here = {purpose: 'totp', scope: 'user-1'};

test('a sealed value opens only where it was sealed', () => {
  const keyring = ring();
  const sealed = keyring.seal('synthetic secret', here);
  assert.equal(keyring.open(sealed, here).toString(), 'synthetic secret');
  for (const other of [{...here, scope: 'user-2'}, {...here, purpose: 'value'}, {...here, environment: 'e'}, {...here, name: 'N'}]) {
    assert.throws(() => keyring.open(sealed, other), SealError);
  }
  assert.ok(!sealed.includes('synthetic'), 'the plain text is not in the sealed text');
});

test('every seal is different, and a damaged one does not open', () => {
  const keyring = ring();
  const a = keyring.seal('same', here);
  assert.notEqual(a, keyring.seal('same', here));
  const parts = a.split('.');
  const flipped = Buffer.from(parts[3], 'base64url');
  flipped[0] ^= 1;
  assert.throws(() => keyring.open([...parts.slice(0, 3), flipped.toString('base64url')].join('.'), here), SealError);
  for (const junk of ['', 'v1', 'v1.k2.AAAA.AAAA', 'v2.k2.x.y', null, 5]) assert.throws(() => keyring.open(/** @type {any} */ (junk), here), SealError);
});

test('the active key seals, and an older key in the file still opens what it sealed', () => {
  const material = {k1: key(), k2: key()};
  const old = createKeyring(parseKeyFile({active: 'k1', keys: {k1: material.k1}}));
  const sealedOld = old.seal('x', here);
  const both = createKeyring(parseKeyFile({active: 'k2', keys: material}));
  assert.equal(both.keyIdOf(sealedOld), 'k1');
  assert.equal(both.keyIdOf(both.seal('x', here)), 'k2');
  assert.equal(both.open(sealedOld, here).toString(), 'x');
  assert.equal(both.keyIdOf(both.seal('x', here, 'k1')), 'k1');
  assert.throws(() => ring(['k3'], 'k3').open(sealedOld, here), SealError, 'a file without the key cannot open it');
  assert.throws(() => createKeyring(parseKeyFile({active: 'k1', keys: {k1: key()}})).open(sealedOld, here), SealError, 'a different key of the same name cannot open it');
});

test('a key file must be exact, and the messages never repeat it', () => {
  const good = key();
  const bad = [
    null, [], {}, {active: 'a'}, {active: 'a', keys: {}}, {active: 'b', keys: {a: good}}, {active: 'a', keys: {a: 'short'}},
    {active: 'a', keys: {a: randomBytes(31).toString('base64') + 'AAAA'}}, {active: 'a', keys: {a: randomBytes(33).toString('base64')}},
    {active: 'a', keys: {a: 5}}, {active: 'a b', keys: {'a b': good}}, {active: 'a', keys: {a: good, b: good}},
    {active: 'a', keys: Object.fromEntries(Array.from({length: 17}, (_, n) => ['k' + n, key()]))},
  ];
  for (const data of bad) assert.throws(() => parseKeyFile(data), ConfigError, JSON.stringify(data)?.slice(0, 60));
  assert.throws(() => parseKeyFile({active: 'a', keys: {a: 'SECRETSECRET'}}), error => error instanceof ConfigError && !/SECRETSECRET/.test(error.message));
  assert.doesNotThrow(() => parseKeyFile({active: 'a', keys: {a: good.replaceAll('+', '-').replaceAll('/', '_')}}), 'base64url is accepted');
});

test('the key file is read from disk with plain errors', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'envsync-keys-'));
  try {
    const path = join(folder, 'keys.json');
    await writeFile(path, JSON.stringify({active: 'a', keys: {a: key()}}));
    assert.equal((await loadKeyring(path)).activeId, 'a');
    await assert.rejects(loadKeyring(join(folder, 'missing.json')), /cannot be read/);
    await writeFile(path, '{"active": "SECRETTEXT"');
    await assert.rejects(loadKeyring(path), error => error instanceof ConfigError && /not valid JSON/.test(error.message) && !/SECRETTEXT/.test(error.message));
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
});
