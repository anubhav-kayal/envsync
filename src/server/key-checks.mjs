import {loadKeyring, SealError} from './keyring.mjs';
import {ConfigError} from './migrations.mjs';

/** The text every key seals to prove itself. It is not secret. */
const known = 'envsync key check v1';
const context = id => ({purpose: 'key-check', scope: id});

/**
 * Where sealed secrets live. Their existence is why a missing key file stops startup. Each later feature that seals
 * something adds its table here. The startup scope lets the server see that a row exists, never what it says.
 */
export const sealedSources = [{table: 'envsync_totp'}, {table: 'envsync_values', vault: true}];

/**
 * What is wrong with the recorded key checks against a key file: a recorded key the file lacks, or one whose bytes
 * differ from the ones that made the record. Empty when they agree.
 * @param {{id: string, sealed: string}[]} rows
 * @param {import('./keyring.mjs').Keyring} keyring
 */
export function keyMismatches(rows, keyring) {
  const problems = [];
  for (const {id, sealed} of rows) {
    if (!keyring.has(id)) {
      problems.push('The key file has no key named ' + id + ', which sealed data in this database. Put the key back in the file.');
      continue;
    }
    let text = null;
    try {
      text = keyring.open(sealed, context(id)).toString();
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
    }
    if (text !== known) problems.push('The key named ' + id + ' in the key file is not the key this database was set up with. Use the original key file.');
  }
  return problems;
}

/**
 * Compares the key file with what the database remembers. Every key already recorded must be in the file and open
 * its check, and keys new to the database are recorded. Returns plain instructions for each problem, empty when the
 * file matches.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {import('./keyring.mjs').Keyring} keyring
 */
export async function keyProblems(store, keyring) {
  return store.within({}, async client => {
    const read = async () => (await client.query('SELECT key_id AS id, sealed FROM envsync_key_checks')).rows;
    const wrong = rows => keyMismatches(rows, keyring);
    let rows = await read();
    if (!rows.length && await sealedDataExists(store)) {
      return ['The database holds sealed data but has no record of which key sealed it. Restore envsync_key_checks from the backup that matches the data.'];
    }
    // A file that does not match is recorded nowhere, so the right file still works afterwards.
    const problems = wrong(rows);
    if (problems.length) return problems;
    const recorded = new Set(rows.map(row => row.id));
    for (const id of keyring.ids) {
      if (!recorded.has(id)) await client.query('INSERT INTO envsync_key_checks(key_id, sealed) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, keyring.seal(known, context(id), id)]);
    }
    // Read again so a second server that recorded the same key first is checked too.
    rows = await read();
    return wrong(rows);
  });
}

/** Whether any sealed secret is stored. */
export async function sealedDataExists(store) {
  for (const {table, vault} of sealedSources) {
    let found;
    try {
      found = await store.within({'envsync.startup': 'on'}, client => client.query(`SELECT 1 FROM ${table} LIMIT 1`));
    } catch (error) {
      // The values table exists only once the vault has been set up, and the role reads it only if migrate granted it.
      // A server that never had the vault has nothing there to look for.
      if (vault && ['42P01', '42501'].includes(/** @type {any} */ (error)?.code)) continue;
      throw error;
    }
    if (found.rowCount) return true;
  }
  return false;
}

/**
 * The startup rules for the key file. With none, accounts install and start normally with authenticator setup off.
 * Startup stops when the vault is on, when sealed data exists, or when the file does not match what the database
 * remembers. Returns the keyring, or null when there is no file.
 * @param {Parameters<typeof keyProblems>[0]} store
 * @param {{path?: string, vault?: boolean}} options
 * @returns {Promise<import('./keyring.mjs').Keyring | null>}
 */
export async function prepareKeys(store, {path = '', vault = false} = {}) {
  const file = path.trim();
  if (!file) {
    if (vault) throw new ConfigError('Set ENVSYNC_KEYS_FILE: the vault cannot run without a key file.');
    if (await sealedDataExists(store)) {
      throw new ConfigError('Set ENVSYNC_KEYS_FILE: this database holds sealed secrets, which need the key file that sealed them.');
    }
    return null;
  }
  const keyring = await loadKeyring(file);
  const problems = await keyProblems(store, keyring);
  if (problems.length) throw new ConfigError(problems.join(' '));
  return keyring;
}
