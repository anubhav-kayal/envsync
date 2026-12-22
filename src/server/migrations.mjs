import {directorySchema, directoryTables, invitationSchema, organizationAccessSchema, seededOrganizationSchema, workspaceLookupSchema} from './directory-schema.mjs';
import {peopleSchema, accountTables, recoveryWithdrawalSchema} from './people-schema.mjs';
import {tokenSchema, tokenTables} from './tokens-schema.mjs';
import {factorTables, authenticatorSchema, recoveryCodeSchema, secondStepSchema, passkeySchema} from './factors-schema.mjs';
import {resetSchema} from './reset-schema.mjs';
import {vaultSchema, vaultTables} from './vault-schema.mjs';
import {keyChecksSchema, keyTables} from './keys-schema.mjs';
import {tombstoneSchema, tombstoneTables} from './tombstones-schema.mjs';
import {ledgerBackfillSchema} from './ledger-backfill.mjs';
import {handoffSchema, handoffTables} from './handoffs-schema.mjs';
import {activitySchema, cleanupSchema, indexSchema, isolatedTables, isolation, limitsSchema, schema, unscopedTables} from './store.mjs';

// Numbered, additive steps. Version 1 is the schema that existed before numbering,
// unchanged, so an existing database adopts it without losing data.
export const migrations = [
  {version: 1, name: 'initial schema', sql: schema + isolation},
  {version: 2, name: 'failed-credential limits', sql: limitsSchema},
  {version: 3, name: 'activity log and settings', sql: activitySchema},
  {version: 4, name: 'cleanup across projects', sql: cleanupSchema},
  {version: 5, name: 'indexes for batched cleanup', sql: indexSchema},
  // Always created, but only accounts mode needs it: startup in today's mode does not wait for it.
  {version: 6, name: 'people and sessions', sql: peopleSchema, accounts: true},
  {version: 7, name: 'withdraw recovery codes', sql: recoveryWithdrawalSchema, accounts: true},
  {version: 8, name: 'organizations, workspaces and projects', sql: directorySchema, accounts: true},
  {version: 9, name: 'organization access', sql: organizationAccessSchema, accounts: true},
  {version: 10, name: 'workspace lookup', sql: workspaceLookupSchema, accounts: true},
  {version: 11, name: 'invitations', sql: invitationSchema, accounts: true},
  {version: 12, name: 'organizations made from the projects file', sql: seededOrganizationSchema, accounts: true},
  {version: 13, name: 'access keys', sql: tokenSchema, accounts: true},
  {version: 14, name: 'key file checks', sql: keyChecksSchema, accounts: true},
  {version: 15, name: 'authenticator secrets', sql: authenticatorSchema, accounts: true},
  {version: 16, name: 'recovery codes', sql: recoveryCodeSchema, accounts: true},
  {version: 17, name: 'second step at sign-in', sql: secondStepSchema, accounts: true},
  {version: 18, name: 'passkeys', sql: passkeySchema, accounts: true},
  {version: 19, name: 'second-factor reset and the account security record', sql: resetSchema, accounts: true},
  // Needed only when the vault is on, so an accounts install without it neither waits for it nor needs its grants.
  {version: 20, name: 'vault: environments and values', sql: vaultSchema, accounts: true, vault: true},
  {version: 21, name: 'handoffs', sql: handoffSchema, accounts: true},
  {version: 22, name: 'project ledger entries for older activity', sql: ledgerBackfillSchema, accounts: true},
  {version: 23, name: 'tombstones of deleted projects', sql: tombstoneSchema, accounts: true},
];

// Arbitrary constant naming the migration lock ("ENVSYNC" in ASCII-ish digits).
const lockKey = 7458319001;

/** A problem the operator can fix; its message is safe to print. */
export class ConfigError extends Error {}

/** Quotes a PostgreSQL identifier. Any name is valid once quoted, except empty, NUL or over 63 bytes. */
export function quoteRole(role) {
  if (typeof role !== 'string' || role === '' || role.includes('\0') || Buffer.byteLength(role) > 63) {
    throw new ConfigError('ENVSYNC_RUNTIME_ROLE must be a role name of 1 to 63 bytes.');
  }
  return '"' + role.replaceAll('"', '""') + '"';
}

/**
 * Every table privilege the server needs, as [table, privileges] pairs. The people and session tables
 * are included only in accounts mode.
 * @returns {[string, string[]][]}
 */
export function runtimeGrants({accounts = false, vault = false} = {}) {
  /** @type {[string, string[]][]} */
  const grants = isolatedTables.map(entry => [entry.table, entry.privileges]);
  for (const entry of unscopedTables) grants.push([entry.table, entry.privileges]);
  if (accounts) {
    for (const entry of [...accountTables, ...directoryTables, ...tokenTables, ...keyTables, ...factorTables, ...handoffTables, ...tombstoneTables]) grants.push([entry.table, entry.privileges]);
    // Deleting a project removes its policy; today's mode never deletes one, so only accounts mode needs this.
    grants.push(['envsync_policies', ['DELETE']]);
  }
  if (accounts && vault) for (const entry of vaultTables) grants.push([entry.table, entry.privileges]);
  grants.push(['envsync_migrations', ['SELECT']]);
  return grants;
}

/** GRANT statements that give a restricted login role exactly what the server uses. */
export function grantStatements(role, {accounts = false, vault = false} = {}) {
  const name = quoteRole(role);
  return ['GRANT USAGE ON SCHEMA public TO ' + name + ';',
    ...runtimeGrants({accounts, vault}).map(([table, privileges]) => `GRANT ${privileges.join(', ')} ON ${table} TO ${name};`)];
}

/**
 * Applies every missing migration in order. Runs on one connection so the
 * advisory lock covers the whole run, and each step has its own transaction
 * without the pool's statement time limit.
 */
export async function migrate(pool, steps = migrations, /** @type {{runtimeRole?: string, accounts?: boolean, vault?: boolean}} */ {runtimeRole, accounts = false, vault = false} = {}) {
  const grants = runtimeRole ? grantStatements(runtimeRole, {accounts, vault}) : [];
  const client = await pool.connect();
  let broken;
  const applied = [];
  // A failed rollback must not hide the error that caused it; the connection is discarded instead.
  const rollback = () => client.query('ROLLBACK').catch(error => { broken = error; });
  try {
    await client.query('SET statement_timeout = 0');
    await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS envsync_migrations (
          version integer PRIMARY KEY CHECK (version > 0),
          name text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      const {rows} = await client.query('SELECT version FROM envsync_migrations');
      const done = new Set(rows.map(row => row.version));
      for (const step of [...steps].sort((a, b) => a.version - b.version)) {
        if (done.has(step.version)) continue;
        await client.query('BEGIN');
        try {
          await client.query(step.sql);
          await client.query('INSERT INTO envsync_migrations(version, name) VALUES ($1, $2)', [step.version, step.name]);
          await client.query('COMMIT');
        } catch (error) {
          await rollback();
          throw error;
        }
        applied.push(step.version);
      }
      if (grants.length) {
        const {rowCount} = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [runtimeRole]);
        if (!rowCount) throw new ConfigError('Role ' + runtimeRole + ' does not exist. Create it, or correct ENVSYNC_RUNTIME_ROLE.');
        await client.query('BEGIN');
        try {
          await client.query(grants.join('\n'));
          // Today's mode may read the tombstones of deleted projects, so the server can refuse their file credentials. It is
          // not required at startup: a database that was never migrated this far simply has none.
          if (!accounts && (await client.query("SELECT to_regclass('envsync_project_tombstones') IS NOT NULL AS there")).rows[0]?.there) {
            await client.query('GRANT SELECT ON envsync_project_tombstones TO ' + quoteRole(runtimeRole) + ';');
          }
          await client.query('COMMIT');
        } catch (error) {
          await rollback();
          throw error;
        }
      }
    } finally {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
      } catch (error) {
        // Keep the original failure; a session that cannot unlock is discarded below.
        broken = error;
      }
    }
    if (broken) throw broken;
    return applied;
  } catch (error) {
    broken ??= error;
    throw error;
  } finally {
    client.release(broken);
  }
}
