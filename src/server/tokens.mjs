import {createHash, randomBytes} from 'node:crypto';
import {cleanName} from './organizations.mjs';

// Access keys: "esk1_" and 43 characters of a random 256-bit value. Only the SHA-256 of a key is stored, so
// the database never holds a usable one; the key is shown once, when it is made. The shape fits the bearer rule
// of the project routes, so the CLI's token variables take a key unchanged.

export const keyPrefix = 'esk1_';
/** The most keys that can be live at once for one person (personal keys) or one project (service keys). */
export const keyLimit = 25;
/** How far ahead a key may expire: one year, with a day for the leap one. */
export const maxLifetimeDays = 366;

const keyShape = /^esk1_[A-Za-z0-9_-]{43}$/;

/** What a key may be allowed to do. Each is a switch the creator turns on; none implies another. */
export const keyPermissions = ['reports:read', 'reports:write', 'policy:write', 'values:read', 'values:write', 'handoffs:write'];

// The actions of authorize() each permission opens. A key never gets more than its owner's own access on top of this.
const opens = {
  'reports:read': ['report.read', 'readiness.read', 'names.read', 'policy.read'],
  'reports:write': ['report.publish'],
  'policy:write': ['policy.read', 'policy.write', 'project_activity.read'],
  'values:read': ['values.read'],
  'values:write': ['values.write'],
  'handoffs:write': ['handoff.create'],
};

/** The actions a set of permissions opens. */
export const permittedActions = list => new Set(list.flatMap(name => Object.hasOwn(opens, name) ? opens[name] : []));

/** A new key. */
export const newKey = () => keyPrefix + randomBytes(32).toString('base64url');

/** The digest a key is stored under, or null when the text cannot be a key. */
export const keyDigest = text => typeof text === 'string' && keyShape.test(text) ? createHash('sha256').update(text).digest('hex') : null;

/** What a list shows to tell keys apart: the prefix and four characters. It reveals 24 of the key's 256 bits. */
export const keyHint = key => key.slice(0, keyPrefix.length + 4);

/**
 * Reads the body of a new key: a name, the permissions, and an optional expiry that is a date or time within a
 * year from now. Returns the input, or the code and title of what is wrong.
 * @param {any} input
 * @param {number} [now] milliseconds, for tests
 * @param {{service?: boolean}} [options] service: a project service key, which cannot make handoffs, so that permission is refused
 */
export function readKeyInput(input, now = Date.now(), {service = false} = {}) {
  const name = cleanName(input.name);
  if (!name) return {wrong: 'name', title: 'Use a name of 1 to 100 characters'};
  const list = input.permissions;
  if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length || !list.every(item => keyPermissions.includes(item)) || service && list.includes('handoffs:write')) {
    return {wrong: 'permissions', title: 'Choose at least one permission, each once: ' + (service ? keyPermissions.filter(item => item !== 'handoffs:write') : keyPermissions).join(', ')};
  }
  let expiresAt = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    const text = input.expiresAt;
    const shape = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/;
    // A date alone means the end of that day, in UTC, so "2027-01-01" is usable all through the first.
    const time = typeof text === 'string' && shape.test(text) ? Date.parse(text.length === 10 ? text + 'T23:59:59Z' : text) : NaN;
    if (!Number.isFinite(time) || time <= now || time > now + maxLifetimeDays * 86400000) {
      return {wrong: 'expires', title: 'Use an expiry date in the future and within a year, or none'};
    }
    expiresAt = new Date(time).toISOString();
  }
  return {name, permissions: [...list].sort((a, b) => keyPermissions.indexOf(a) - keyPermissions.indexOf(b)), expiresAt};
}
