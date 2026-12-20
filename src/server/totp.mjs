import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

// Time-based one-time codes per RFC 6238 on top of HOTP (RFC 4226). Authenticator apps use SHA-1, six digits and
// 30 seconds, which is what is issued; the other hashes and eight digits exist so the RFC's own vectors can be checked.

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding, the form authenticator apps take for a setup key. */
export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

/** The bytes of a base32 text, ignoring case, spaces, hyphens and padding. Null when it is not base32. */
export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  if (!clean || [...clean].some(letter => !alphabet.includes(letter))) return null;
  let bits = 0;
  let value = 0;
  const out = [];
  for (const letter of clean) {
    value = (value << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, the size RFC 4226 recommends. */
export const newSecret = () => randomBytes(20);

/**
 * The code for one counter value (RFC 4226 section 5.3).
 * @param {Buffer} secret
 * @param {number} counter
 * @param {{digits?: number, algorithm?: 'sha1' | 'sha256' | 'sha512'}} [options]
 */
export function hotp(secret, counter, {digits = 6, algorithm = 'sha1'} = {}) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac(algorithm, secret).update(message).digest();
  const offset = hash[hash.length - 1] & 15;
  const number = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, '0');
}

/** The step (counter) a moment in time falls in. */
export const stepAt = (milliseconds, period = 30) => Math.floor(milliseconds / 1000 / period);

/** The code showing at a moment, in milliseconds since 1970. */
export const totp = (secret, milliseconds, {period = 30, ...options} = {}) => hotp(secret, stepAt(milliseconds, period), options);

/** The code as typed: six digits, spaces allowed. Null when it cannot be one. */
export function normalizeTotp(text) {
  if (typeof text !== 'string' || text.length > 16) return null;
  const digits = text.replace(/\s/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * The step whose code equals `typed`, looking one step either side of now for clock drift, or null.
 * Every candidate is compared, in constant time, whether or not an earlier one matched.
 * @param {Buffer} secret
 * @param {string} typed
 * @param {number} now milliseconds
 */
export function matchStep(secret, typed, now, {window = 1, period = 30} = {}) {
  const wanted = normalizeTotp(typed);
  if (!wanted) return null;
  const current = stepAt(now, period);
  let found = null;
  for (let step = current - window; step <= current + window; step++) {
    const equal = timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(wanted));
    if (equal && (found === null || step > found)) found = step;
  }
  return found;
}

/** The otpauth address an authenticator app reads, which the setup QR code carries. */
export function otpauthUri({secret, account, issuer = 'EnvSync'}) {
  const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(account);
  return 'otpauth://totp/' + label + '?secret=' + base32Encode(secret) + '&issuer=' + encodeURIComponent(issuer) + '&algorithm=SHA1&digits=6&period=30';
}
