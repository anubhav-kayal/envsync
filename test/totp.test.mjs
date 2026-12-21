import assert from 'node:assert/strict';
import test from 'node:test';
import {base32Decode, base32Encode, hotp, matchStep, newSecret, normalizeTotp, otpauthUri, stepAt, totp} from '../src/server/totp.mjs';

// RFC 6238 appendix B: eight digits, one secret per hash, at these times.
const secrets = {
  sha1: Buffer.from('12345678901234567890'),
  sha256: Buffer.from('12345678901234567890123456789012'),
  sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
};
const vectors = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

test('RFC 6238 vectors pass for SHA-1, SHA-256 and SHA-512', () => {
  for (const [seconds, sha1, sha256, sha512] of vectors) {
    for (const [algorithm, expected] of [['sha1', sha1], ['sha256', sha256], ['sha512', sha512]]) {
      assert.equal(totp(secrets[algorithm], seconds * 1000, {digits: 8, algorithm: /** @type {any} */ (algorithm)}), expected, algorithm + ' at ' + seconds);
    }
  }
});

test('RFC 4226 counter vectors pass', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  expected.forEach((code, counter) => assert.equal(hotp(secrets.sha1, counter), code));
});

test('a code is accepted one step either side of now and no further, and the step is reported', () => {
  const secret = newSecret();
  const now = 1_700_000_000_000;
  const step = stepAt(now);
  for (const offset of [-1, 0, 1]) assert.equal(matchStep(secret, hotp(secret, step + offset), now), step + offset);
  for (const offset of [-2, 2]) assert.equal(matchStep(secret, hotp(secret, step + offset), now), null);
  assert.equal(matchStep(secret, hotp(secret, step).replace(/^(.)/, d => String((Number(d) + 1) % 10)), now), null);
  assert.equal(matchStep(secret, ' ' + hotp(secret, step).slice(0, 3) + ' ' + hotp(secret, step).slice(3), now), step, 'spaces are ignored');
});

test('typed codes that cannot be codes are refused before any check', () => {
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 34', null, undefined, 123456, '0'.repeat(40)]) {
    assert.equal(normalizeTotp(/** @type {any} */ (bad)), null);
    assert.equal(matchStep(secrets.sha1, /** @type {any} */ (bad), 0), null);
  }
});

test('the setup key is base32 that round-trips, and the address names the issuer and key', () => {
  const secret = newSecret();
  assert.equal(secret.length, 20);
  const text = base32Encode(secret);
  assert.match(text, /^[A-Z2-7]{32}$/);
  assert.deepEqual(base32Decode(text), secret);
  assert.deepEqual(base32Decode(text.toLowerCase().replace(/(.{4})/g, '$1 ')), secret);
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32Decode('not base32!'), null);
  const uri = otpauthUri({secret, account: 'owner@example.test', issuer: 'EnvSync'});
  assert.equal(uri, 'otpauth://totp/EnvSync:owner%40example.test?secret=' + text + '&issuer=EnvSync&algorithm=SHA1&digits=6&period=30');
});
