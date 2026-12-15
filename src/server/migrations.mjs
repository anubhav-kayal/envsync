import {isolatedTables, isolation, schema} from './store.mjs';

// Numbered, additive steps. Version 1 is the schema that existed before numbering,
// unchanged, so an existing database adopts it without losing data.
export const migrations = [
  {version: 1, name: 'initial schema', sql: schema + isolation},
];

// Arbitrary constant naming the migration lock ("ENVSYNC" in ASCII-ish digits).
const lockKey = 7458319001;

const rolePattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export function quoteRole(role) {
  if (typeof role !== 'string' || !rolePattern.test(role)) throw new Error('ENVSYNC_RUNTIME_ROLE must be a simple role name.');
  return '"' + role + '"';
}

/**
 * Every table privilege the server needs, as [table, privileges] pairs.
 * @returns {[string, string[]][]}
 */
export function runtimeGrants() {
  /** @type {[string, string[]][]} */
  const grants = isolatedTables.map(entry => [entry.table, entry.privileges]);
  grants.push(['envsync_migrations', ['SELECT']]);
  return grants;
}

/** GRANT statements that give a restricted login role exactly what the server uses. */
export function grantStatements(role) {
  const name = quoteRole(role);
  return ['GRANT USAGE ON SCHEMA public TO ' + name + ';',
    ...runtimeGrants().map(([table, privileges]) => `GRANT ${privileges.join(', ')} ON ${table} TO ${name};`)];
}

/**
 * Applies every missing migration in order. Runs on one connection so the
 * advisory lock covers the whole run, and each step has its own transaction
 * without the pool's statement time limit.
 */
export async function migrate(pool, steps = migrations, /** @type {{runtimeRole?: string}} */ {runtimeRole} = {}) {
  const grants = runtimeRole ? grantStatements(runtimeRole) : [];
  const client = await pool.connect();
  let broken;
  const applied = [];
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
          await client.query('ROLLBACK');
          throw error;
        }
        applied.push(step.version);
      }
      if (grants.length) {
        await client.query('BEGIN');
        try {
          await client.query(grants.join('\n'));
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
    }
    return applied;
  } catch (error) {
    // A failed unlock or rollback leaves the session in an unknown state: discard it.
    broken = error;
    throw error;
  } finally {
    client.release(broken);
  }
}
