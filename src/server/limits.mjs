import {createHash} from 'node:crypto';

/**
 * Failure rules, in seconds. A bucket blocks for `block` seconds once it has seen
 * `max` failures inside one `window`.
 */
export const rules = {
  credential: {max: 20, window: 900, block: 900},
  address: {max: 60, window: 900, block: 900},
  // Password sign-in: ten wrong passwords for one address from one place block that pair for 15 minutes.
  password: {max: 10, window: 900, block: 900},
  // Across every place, wrong guesses at one account each wait a short, capped time (`block` seconds) once five
  // have landed. Only a failed attempt waits and nothing here is ever checked before a password, so this rule can
  // never refuse the right one: a stranger cannot use it to lock the owner out.
  account: {max: 5, window: 900, block: 2},
  // Codes for the second step of sign-in. A waiting sign-in gets five wrong codes and then ends, so the password must be
  // entered again; across every waiting sign-in one person gets twenty wrong codes in 15 minutes.
  secondStep: {max: 5, window: 900, block: 900},
  secondStepUser: {max: 20, window: 900, block: 900},
  // Verify on a session: five wrong codes lock that session for 15 minutes, and twenty across a person's sessions lock them.
  verifySession: {max: 5, window: 900, block: 900},
  verifyUser: {max: 20, window: 900, block: 900},
  // A first password costs a hash each time, so a session may try it only a few times an hour, success or not.
  firstPassword: {max: 5, window: 3600, block: 3600},
  // Creating accounts and spending codes, counted per address whether or not they succeed.
  register: {max: 10, window: 3600, block: 3600},
  // Invitation codes that were wrong, counted per person and per address. A code has about 79 bits, so this only keeps noise down.
  invitation: {max: 20, window: 900, block: 900},
  // Making things, counted per person for every attempt that gets as far as the work, whether or not it succeeds.
  // The attempt that reaches `max` is still served; the next is refused until `block` seconds have passed.
  createOrganization: {max: 5, window: 3600, block: 900},
  createWorkspace: {max: 30, window: 3600, block: 900},
  createProject: {max: 30, window: 3600, block: 900},
  createInvitation: {max: 30, window: 3600, block: 900},
  createKey: {max: 10, window: 3600, block: 1800},
  // Setting up or renewing a second factor, and the first code that confirms an authenticator.
  factorSetup: {max: 10, window: 3600, block: 1800},
  factorCode: {max: 10, window: 900, block: 900},
  // Resetting another person's second factors: far fewer than anything else, because it opens an account to a password alone.
  // Counted in one step (see `reserve`), so the attempt that fills the bucket is the first refused: `max` is one more than the three served.
  memberReset: {max: 4, window: 3600, block: 3600},
  // Handoffs: a person's own making, a made-without-an-account making per address, and unknown links per address, so a link cannot be guessed.
  createHandoff: {max: 30, window: 3600, block: 900},
  publicHandoff: {max: 10, window: 3600, block: 3600},
  handoffGuess: {max: 30, window: 900, block: 900},
  // Stored values and environments, counted per person or key for every request that is allowed to get as far as the work.
  // Reads are many (a pipeline pulls on every run), saves fewer, and a new environment is rare.
  readValue: {max: 120, window: 60, block: 60},
  saveValue: {max: 60, window: 60, block: 60},
  createEnvironment: {max: 30, window: 3600, block: 900},
  // A search reads many reports, so each is counted per person, a minute at a time.
  find: {max: 120, window: 60, block: 60},
  // The avatar stacks of the directory: one read of who can open each project, counted per person.
  projectPeople: {max: 60, window: 60, block: 60},
};

/**
 * Counts one attempt against every bucket before the secret is checked, so parallel guesses are counted as they arrive and
 * not after they have been judged. Returns the seconds each bucket now blocks for (0 when open); a bucket that blocks
 * means this attempt must be refused unchecked. A right answer gives its attempt back with `forgive`.
 * @param {{fail(key: string, rule: object): Promise<number>}} limits
 * @param {[string, {max: number, window: number, block: number}][]} buckets
 */
export async function reserve(limits, buckets) {
  const seconds = [];
  for (const [key, rule] of buckets) seconds.push(await limits.fail(key, rule));
  return seconds;
}

/** A fixed-length, non-reversible bucket name, so stored rows never hold a credential or address. */
export const bucketKey = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');

/**
 * Records one failure and returns the new counters. Times are milliseconds. A bucket
 * that is already blocked is returned unchanged, so a block is never extended by retries.
 * @param {{attempts: number, windowStarted: number, blockedUntil: number | null} | undefined} row
 * @param {number} now
 * @param {{max: number, window: number, block: number}} rule
 */
export function advance(row, now, rule) {
  if (row?.blockedUntil && row.blockedUntil > now) return row;
  const fresh = !row || now - row.windowStarted >= rule.window * 1000;
  const attempts = fresh ? 1 : row.attempts + 1;
  return {
    attempts,
    windowStarted: fresh ? now : row.windowStarted,
    blockedUntil: attempts >= rule.max ? now + rule.block * 1000 : null,
  };
}

/** Whole seconds until a bucket is open again; 0 when it is not blocked. */
export function retryAfter(row, now) {
  return row?.blockedUntil && row.blockedUntil > now ? Math.ceil((row.blockedUntil - now) / 1000) : 0;
}

/**
 * Limits held in memory: bounded, and forgotten on restart. For general traffic,
 * and for tests. Sensitive limits use the PostgreSQL store instead.
 * Every limit store has the same three methods and returns seconds to wait.
 */
export function memoryLimits({now = Date.now, capacity = 10000} = {}) {
  const rows = new Map();
  return {
    async check(key) {
      return retryAfter(rows.get(key)?.row, now());
    },
    async fail(key, rule) {
      const time = now();
      const row = advance(rows.get(key)?.row, time, rule);
      rows.delete(key);
      rows.set(key, {row, expires: Math.max(row.windowStarted + rule.window * 1000, row.blockedUntil ?? 0)});
      if (rows.size > capacity) {
        for (const [name, entry] of rows) if (entry.expires <= time) rows.delete(name);
        // Still full of live entries: drop the oldest rather than grow without bound.
        while (rows.size > capacity) rows.delete(rows.keys().next().value);
      }
      return retryAfter(row, time);
    },
    async clear(key) {
      rows.delete(key);
    },
    // Gives back one counted attempt, unless the bucket has already blocked.
    async forgive(key) {
      const row = rows.get(key)?.row;
      if (!row || retryAfter(row, now()) || row.attempts <= 0) return;
      rows.get(key).row = {...row, attempts: row.attempts - 1};
    },
  };
}
