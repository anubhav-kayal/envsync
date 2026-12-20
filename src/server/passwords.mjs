import {randomBytes, scrypt, timingSafeEqual} from 'node:crypto';

// scrypt with N=2^15, r=8, p=3. Node's default memory limit (32 MiB) is too small for these
// parameters, so the limit is raised to 64 MiB for each hash; the concurrency below bounds the total.
const params = {N: 32768, r: 8, p: 3};
const maxmem = 64 * 1024 * 1024;
const keyLength = 32;
const saltLength = 16;
const marker = 'scrypt';

/** Every hashing slot and queue place is taken; the caller should answer 429 and ask to retry. */
export class PasswordBusy extends Error {
  constructor() {
    super('Too many password checks are running.');
    this.name = 'PasswordBusy';
  }
}

/** The password is not acceptable for a new account or a change. The message is safe to show. */
export class PasswordRejected extends Error {}

/** A new password is 12 characters or more, and at most 256 bytes so one request cannot cost more than a hash. */
export function checkPassword(password) {
  if (typeof password !== 'string' || [...password].length < 12) throw new PasswordRejected('Use at least 12 characters.');
  if (Buffer.byteLength(password) > 256) throw new PasswordRejected('Use at most 256 bytes.');
  return password;
}

const scryptAsync = (password, salt, length, options) => new Promise((resolve, reject) => {
  scrypt(password, salt, length, options, (error, key) => error ? reject(error) : resolve(key));
});

/**
 * Parses 'scrypt$N$r$p$salt$key'. Returns null for anything else, and for parameters outside the
 * range this server would run, so a stored value can never make a check cost more than a new hash.
 */
function parse(stored) {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== marker) return null;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64url');
  const key = Buffer.from(parts[5], 'base64url');
  const valid = Number.isInteger(N) && N >= 2 ** 14 && N <= params.N && (N & (N - 1)) === 0
    && Number.isInteger(r) && r >= 1 && r <= params.r && Number.isInteger(p) && p >= 1 && p <= params.p
    && salt.length >= 8 && salt.length <= 64 && key.length >= 16 && key.length <= 64;
  return valid ? {N, r, p, salt, key} : null;
}

/**
 * Hashes and checks passwords on the thread pool, with at most `concurrency` running and at most
 * `queue` waiting; the next caller gets PasswordBusy immediately instead of piling up memory.
 * `derive` is a seam for tests.
 * @param {{concurrency?: number, queue?: number, derive?: (password: string | Buffer, salt: Buffer, length: number, options: object) => Promise<Buffer>}} [options]
 */
export function createPasswordHasher({concurrency = 2, queue = 4, derive = scryptAsync} = {}) {
  let running = 0;
  const waiting = [];

  async function slot(work) {
    if (running >= concurrency) {
      if (waiting.length >= queue) throw new PasswordBusy();
      await new Promise(resolve => waiting.push(resolve));
    } else running++;
    try {
      return await work();
    } finally {
      // Hand the slot straight to the next waiter, so the running count never exceeds the limit.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  const derived = (password, salt, N, r, p, length) =>
    derive(password.normalize('NFKC'), salt, length, {N, r, p, maxmem});

  // Checked against a fixed value when the account does not exist, so the cost is the same.
  const decoy = randomBytes(keyLength);
  const decoySalt = randomBytes(saltLength);

  return {
    get busy() { return {running, waiting: waiting.length}; },

    /** The stored form of a new password. Call checkPassword first. */
    hash: password => slot(async () => {
      const salt = randomBytes(saltLength);
      const key = await derived(password, salt, params.N, params.r, params.p, keyLength);
      return [marker, params.N, params.r, params.p, salt.toString('base64url'), key.toString('base64url')].join('$');
    }),

    /**
     * True when the password matches. With no stored hash, or one that cannot be read, it still does
     * the work and returns false, so a missing account looks like a wrong password.
     * @param {string} password
     * @param {string | null | undefined} stored
     */
    verify: (password, stored) => slot(async () => {
      const found = parse(stored);
      const use = found ?? {...params, salt: decoySalt, key: decoy};
      const key = await derived(typeof password === 'string' ? password : '', use.salt, use.N, use.r, use.p, use.key.length);
      return Boolean(found) && key.length === use.key.length && timingSafeEqual(key, use.key);
    }),

    /** True when a stored hash was made with weaker parameters than today's and should be replaced after a good sign-in. */
    needsRehash(stored) {
      const found = parse(stored);
      return !found || found.N !== params.N || found.r !== params.r || found.p !== params.p || found.key.length !== keyLength;
    },
  };
}
