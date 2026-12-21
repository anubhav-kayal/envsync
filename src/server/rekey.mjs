import {keyMismatches} from './key-checks.mjs';
import {SealError} from './keyring.mjs';
import {sealContext} from './values.mjs';

/** Where a sealed authenticator secret belongs; the same binding postgresFactors uses. */
const totpContext = (userId, name) => ({purpose: 'totp', scope: userId, name});

/**
 * Seals again, with the active key of the key file, everything still sealed with another key: stored values and
 * authenticator secrets. It is run by an operator with the owner role while the old keys stay in the file. Work goes in
 * small batches, each its own transaction that locks the rows it changes, so it can be stopped at any point and run
 * again: a row already under the active key is never touched twice, and a row that cannot be opened (its key is not in
 * the file, or its binding is wrong) is counted and left alone, never altered. Nothing is printed that came from a row.
 * @param {{query(sql: string, args?: unknown[]): Promise<{rows: any[], rowCount?: number | null}>, connect?: () => Promise<any>}} admin
 * @param {import('./keyring.mjs').Keyring} keyring
 * @param {{batch?: number, maxBatches?: number, print?: (line: string) => void}} [options]
 *   `maxBatches` stops after that many batches, for a planned pause; `done` in the answer then says whether work is left.
 * @returns {Promise<{values: number, secrets: number, blocked: number, done: boolean}>}
 */
export async function rekey(admin, keyring, {batch = 200, maxBatches = Infinity, print = () => {}} = {}) {
  const active = keyring.activeId;
  const result = {values: 0, secrets: 0, blocked: 0, done: true};
  let batches = 0;
  const client = typeof admin.connect === 'function' ? await admin.connect() : admin;
  /** Runs one batch in a transaction; `work` returns the rows it handled (0 ends the source). */
  const inTransaction = async work => {
    await client.query('BEGIN');
    try {
      const count = await work();
      await client.query('COMMIT');
      return count;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  };
  try {
    // A key file whose bytes differ from what the database was sealed with must not seal anything.
    const problems = keyMismatches((await client.query('SELECT key_id AS id, sealed FROM envsync_key_checks')).rows, keyring);
    if (problems.length) throw new Error(problems.join(' '));
    // The key check comes first, so the active key is recorded as soon as anything is sealed with it.
    await client.query('INSERT INTO envsync_key_checks(key_id, sealed) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [active, keyring.seal('envsync key check v1', {purpose: 'key-check', scope: active})]);
    // Values: walk the table in key order so a row that cannot be opened is passed by, not found again.
    let last = [''];
    for (;;) {
      if (batches >= maxBatches) {
        result.done = false;
        break;
      }
      const seen = await inTransaction(async () => {
        const {rows} = await client.query(`SELECT environment_id, key, project, sealed FROM envsync_values
          WHERE (environment_id, key) > ($1, $2) AND key_id <> $3 ORDER BY environment_id, key LIMIT $4 FOR UPDATE`, [last[0], last[1] ?? '', active, batch]);
        for (const row of rows) {
          last = [row.environment_id, row.key];
          try {
            const plain = keyring.open(row.sealed, sealContext(row.project, row.environment_id, row.key));
            const sealed = keyring.seal(plain, sealContext(row.project, row.environment_id, row.key));
            await client.query('UPDATE envsync_values SET sealed = $3, key_id = $4 WHERE environment_id = $1 AND key = $2', [row.environment_id, row.key, sealed, active]);
            result.values++;
          } catch (error) {
            if (!(error instanceof SealError)) throw error;
            result.blocked++;
          }
        }
        return rows.length;
      });
      batches++;
      if (seen < batch) break;
    }
    // Authenticator secrets, a person at a time in the same way.
    let user = '';
    while (result.done) {
      if (batches >= maxBatches) {
        result.done = false;
        break;
      }
      const seen = await inTransaction(async () => {
        const {rows} = await client.query(`SELECT user_id, secret, pending FROM envsync_totp WHERE user_id > $1
          AND ((secret IS NOT NULL AND split_part(secret, '.', 2) <> $3) OR (pending IS NOT NULL AND split_part(pending, '.', 2) <> $3))
          ORDER BY user_id LIMIT $2 FOR UPDATE`, [user, batch, active]);
        for (const row of rows) {
          user = row.user_id;
          const next = {};
          for (const name of /** @type {const} */ (['secret', 'pending'])) {
            if (row[name] === null || keyring.keyIdOf(row[name]) === active) continue;
            try {
              next[name] = keyring.seal(keyring.open(row[name], totpContext(row.user_id, name)), totpContext(row.user_id, name));
            } catch (error) {
              if (!(error instanceof SealError)) throw error;
              result.blocked++;
            }
          }
          for (const [name, sealed] of Object.entries(next)) {
            await client.query(`UPDATE envsync_totp SET ${name === 'secret' ? 'secret' : 'pending'} = $2 WHERE user_id = $1`, [row.user_id, sealed]);
            result.secrets++;
          }
        }
        return rows.length;
      });
      batches++;
      if (seen < batch) break;
    }
  } finally {
    if (client !== admin) client.release?.();
  }
  print('Sealed again with key ' + active + ': ' + result.values + ' stored value(s), ' + result.secrets + ' authenticator secret(s).');
  if (result.blocked) print(result.blocked + ' sealed item(s) could not be opened with this key file and were left as they are. Put the key that sealed them in the file and run rekey again.');
  if (!result.done) print('Stopped early as asked. Run rekey again to continue.');
  return result;
}
