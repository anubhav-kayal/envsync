import {maxKeys, maxValueLength, nameShape} from '../vault-limits.mjs';

/** Where a sealed value belongs: its project, environment and name. A ciphertext moved to another row does not open there. */
export const sealContext = (project, environment, name) => ({purpose: 'vault-value', scope: project, environment, name});

const bad = (wrong, title) => ({wrong, title});
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Reads the body of a save: `set` (names and their new values), `rename` (old name to new name, value kept) and `remove`
 * (names). A name may appear once in all of them, so the order of the three never matters. Returns the changes, or the
 * code and title of what is wrong. Nothing here is logged or returned with a value in it.
 * @param {any} input
 */
export function readValuesInput(input) {
  for (const name of Object.keys(input)) if (!['set', 'rename', 'remove'].includes(name)) return bad('body', 'Send set, rename and remove only');
  const {set = {}, rename = {}, remove = []} = input;
  if (!isObject(set) || !isObject(rename) || !Array.isArray(remove)) return bad('body', 'set and rename are objects, remove is a list of names');
  const seen = new Set();
  const once = name => {
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  };
  /** @type {[string, string][]} */
  const sets = [];
  for (const [name, value] of Object.entries(set)) {
    if (!nameShape.test(name)) return bad('name', 'Names start with a letter or underscore and use letters, digits, underscore, dot and hyphen, up to 128 characters');
    if (typeof value !== 'string' || value.length > maxValueLength || value.includes('\0')) return bad('value', 'A value is text of up to ' + maxValueLength + ' characters, without a NUL character');
    if (!once(name)) return bad('overlap', 'A name may appear once in a save');
    sets.push([name, value]);
  }
  /** @type {[string, string][]} */
  const renames = [];
  for (const [from, to] of Object.entries(rename)) {
    if (!nameShape.test(from) || typeof to !== 'string' || !nameShape.test(to) || from === to) return bad('name', 'A rename needs two different valid names');
    if (!once(from) || !once(to)) return bad('overlap', 'A name may appear once in a save');
    renames.push([from, to]);
  }
  /** @type {string[]} */
  const removes = [];
  for (const name of remove) {
    if (typeof name !== 'string' || !nameShape.test(name)) return bad('name', 'remove lists valid names');
    if (!once(name)) return bad('overlap', 'A name may appear once in a save');
    removes.push(name);
  }
  if (!sets.length && !renames.length && !removes.length) return bad('body', 'Send at least one change');
  if (seen.size > 2 * maxKeys) return bad('body', 'Too many changes in one save');
  return {sets, renames, removes};
}
