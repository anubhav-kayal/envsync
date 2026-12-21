import {entryBytes, maxEnvironmentBytes, maxKeys, maxValueLength, nameShape, portableName} from '../vault-limits.mjs';
import {recordProjectEvent} from './activity.mjs';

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

/**
 * Stored values, sealed with the key file. `keyring` seals and opens; a value is plain only inside this module and
 * for the response of a read. Saves run in one transaction under a lock on the environment, so revisions and the
 * size limit hold however many arrive at once.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {import('./keyring.mjs').Keyring} keyring
 */
export function postgresValues(store, keyring) {
  const inProject = (project, work) => store.within({'envsync.project': project}, work);
  /** The environment row, locked against a save while it is read, so its revision and its values agree. */
  const shared = (client, project, slug) => client.query('SELECT id, name, revision FROM envsync_environments WHERE project = $1 AND slug = $2 FOR SHARE', [project, slug]).then(result => result.rows[0]);
  return {
    /**
     * The names stored in an environment, in entry order, whether each is portable, and when each was last stored (to the
     * microsecond, as text, so two saves never share a stamp). No value is opened.
     * @param {string} project
     * @param {string} slug
     */
    names: (project, slug) => inProject(project, async client => {
      const env = await shared(client, project, slug);
      if (!env) return {problem: 'missing'};
      const {rows} = await client.query(`SELECT key, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp FROM envsync_values WHERE environment_id = $1 ORDER BY position`, [env.id]);
      return {revision: env.revision, names: rows.map(row => ({name: row.key, portable: portableName(row.key), updatedAt: row.stamp}))};
    }),

    /**
     * Opens every value of an environment, in entry order. The read is recorded in the same transaction before anything is
     * returned, so if recording fails the transaction fails and no value leaves. A caller that already holds this revision
     * (`ifNoneMatch`) is told so, and nothing is opened or recorded.
     * @param {string} project
     * @param {string} slug
     * @param {{format: string, ifNoneMatch: number | null, actor: import('./principal.mjs').Principal, address?: string | null}} options
     */
    read: (project, slug, {format, ifNoneMatch, actor, address = null}) => inProject(project, async client => {
      const env = await shared(client, project, slug);
      if (!env) return {problem: 'missing'};
      if (ifNoneMatch === env.revision) return {revision: env.revision, notModified: true};
      const {rows} = await client.query('SELECT key, sealed FROM envsync_values WHERE environment_id = $1 ORDER BY position', [env.id]);
      /** @type {[string, string][]} */
      const entries = rows.map(row => [row.key, keyring.open(row.sealed, sealContext(project, env.id, row.key)).toString('utf8')]);
      await recordProjectEvent(client, project, {actor, action: 'values.read', subject: {kind: 'environment', id: slug, label: env.name}, detail: {format, revision: env.revision, keys: entries.length}, address});
      return {revision: env.revision, entries};
    }),

    /**
     * Applies a save to an environment, or changes nothing. `expected` is the revision the caller saw (null saves over
     * any revision). Returns the new revision, key count and size, or `{problem}`: missing, stale (with the current
     * revision), key_missing, name_taken, too_many or too_large.
     * @param {string} project
     * @param {string} slug
     * @param {Exclude<ReturnType<typeof readValuesInput>, {wrong: string}>} changes
     * @param {number | null} expected
     * @param {import('./principal.mjs').Principal} actor
     * @param {string | null} [address]
     */
    save: (project, slug, changes, expected, actor, address = null) => inProject(project, async client => {
      const {rows: [env]} = await client.query('SELECT id, name, revision FROM envsync_environments WHERE project = $1 AND slug = $2 FOR UPDATE', [project, slug]);
      if (!env) return {problem: 'missing'};
      if (expected !== null && env.revision !== expected) return {problem: 'stale', revision: env.revision};
      const {rows} = await client.query('SELECT key, position, size FROM envsync_values WHERE environment_id = $1', [env.id]);
      const have = new Map(rows.map(row => [row.key, {position: row.position, size: row.size}]));
      let next = rows.reduce((top, row) => Math.max(top, row.position), -1) + 1;
      const {sets, renames, removes} = changes;
      for (const [from, to] of renames) {
        if (!have.has(from)) return {problem: 'key_missing'};
        if (have.has(to)) return {problem: 'name_taken'};
      }
      // Sizes first, so a save that does not fit writes nothing and opens no value.
      const after = new Map(have);
      for (const name of removes) after.delete(name);
      for (const [from, to] of renames) {
        const row = /** @type {{position: number, size: number}} */ (after.get(from));
        after.delete(from);
        after.set(to, {position: row.position, size: row.size - entryBytes(from, '') + entryBytes(to, '')});
      }
      for (const [name, value] of sets) after.set(name, {position: after.get(name)?.position ?? next++, size: entryBytes(name, value)});
      if (after.size > maxKeys) return {problem: 'too_many'};
      let size = 1;
      for (const row of after.values()) size += row.size;
      if (size > maxEnvironmentBytes) return {problem: 'too_large'};

      const seal = (plain, name) => keyring.seal(plain, sealContext(project, env.id, name));
      if (removes.length) await client.query('DELETE FROM envsync_values WHERE environment_id = $1 AND key = ANY($2)', [env.id, removes]);
      for (const [from, to] of renames) {
        // The value is opened and sealed again for its new name here and goes nowhere else.
        const {rows: [row]} = await client.query('SELECT sealed FROM envsync_values WHERE environment_id = $1 AND key = $2', [env.id, from]);
        const sealed = seal(keyring.open(row.sealed, sealContext(project, env.id, from)), to);
        await client.query('UPDATE envsync_values SET key = $3, sealed = $4, key_id = $5, size = $6, updated_by = $7, updated_at = now() WHERE environment_id = $1 AND key = $2',
          [env.id, from, to, sealed, keyring.keyIdOf(sealed), /** @type {{size: number}} */ (after.get(to)).size, actor.id]);
      }
      for (const [name, value] of sets) {
        const sealed = seal(value, name);
        await client.query(`INSERT INTO envsync_values(environment_id, project, key, position, key_id, sealed, size, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (environment_id, key) DO UPDATE SET key_id = $5, sealed = $6, size = $7, updated_by = $8, updated_at = now()`,
        [env.id, project, name, /** @type {{position: number}} */ (after.get(name)).position, keyring.keyIdOf(sealed), sealed, /** @type {{size: number}} */ (after.get(name)).size, actor.id]);
      }
      const {rows: [saved]} = await client.query('UPDATE envsync_environments SET revision = revision + 1, updated_by = $2, updated_at = now() WHERE id = $1 RETURNING revision', [env.id, actor.id]);
      // Every name set is recorded, without saying whether its value changed. No value is ever recorded.
      await recordProjectEvent(client, project, {actor, action: 'values.saved', subject: {kind: 'environment', id: slug, label: env.name},
        detail: {revision: saved.revision, set: sets.map(([name]) => name).sort(), renamed: renames.map(([from, to]) => ({from, to})), removed: [...removes].sort()}, address});
      return {revision: saved.revision, keys: after.size, size};
    }),
  };
}
