import {ConfigError, grantStatements, migrations, quoteRole, runtimeGrants} from './migrations.mjs';
import {verifyRestrictedRole} from './store.mjs';

/**
 * Checks what the server needs from its database role and returns plain
 * instructions for anything missing. An empty list means the server can start.
 * Only accounts mode needs the people and session tables and their migration.
 */
export async function startupProblems(pool, steps = migrations, {accounts = false, vault = false} = {}) {
  const {rows: [{role}]} = await pool.query('SELECT current_user AS role');
  const problems = [];
  const grants = [];
  const hint = 'Run "migrate" with the database owner role';
  const withRole = hint + ' and ENVSYNC_RUNTIME_ROLE=' + role + (accounts ? ' and ENVSYNC_ACCOUNTS=true' : '') + (vault ? ' and ENVSYNC_VAULT=true' : '');
  const {rows: [{usage}]} = await pool.query("SELECT has_schema_privilege(current_user, 'public', 'USAGE') AS usage");
  if (!usage) {
    // Without USAGE the tables look absent, so report the real cause and stop.
    return ['Database role ' + role + ' cannot use schema public. ' + withRole + ', or apply these grants as the database owner:',
      ...grantStatements(role, {accounts, vault})];
  }
  for (const [table, privileges] of runtimeGrants({accounts, vault})) {
    const {rows: [found]} = await pool.query('SELECT to_regclass($1) IS NOT NULL AS exists', [table]);
    if (!found?.exists) {
      problems.push('Table ' + table + ' does not exist. ' + withRole + '.');
      continue;
    }
    const missing = [];
    for (const privilege of privileges) {
      const {rows: [{allowed}]} = await pool.query('SELECT has_table_privilege(current_user, $1, $2) AS allowed', [table, privilege]);
      if (!allowed) missing.push(privilege);
    }
    if (missing.length) grants.push(`GRANT ${missing.join(', ')} ON ${table} TO ${quoteRole(role)};`);
  }
  if (grants.length) {
    problems.push('Database role ' + role + ' is missing access. Run "migrate" with ENVSYNC_RUNTIME_ROLE=' + role
      + (accounts ? ' and ENVSYNC_ACCOUNTS=true' : '') + (vault ? ' and ENVSYNC_VAULT=true' : '') + ', or apply these grants as the database owner:', ...grants);
  }
  if (!problems.length) {
    const {rows} = await pool.query('SELECT version FROM envsync_migrations');
    const done = new Set(rows.map(row => row.version));
    const pending = steps.filter(step => (accounts || !step.accounts) && (vault || !step.vault) && !done.has(step.version)).map(step => step.version);
    if (pending.length) problems.push('Database migrations ' + pending.join(', ') + ' have not been applied. ' + withRole + '.');
  }
  return problems;
}

/**
 * Checks that the database role cannot bypass row-level security. The vault requires it, so there a role that can
 * stops startup with a message the operator can act on; otherwise the plain failure of verifyRestrictedRole stands.
 * @param {Parameters<typeof verifyRestrictedRole>[0]} pool
 * @param {{accounts?: boolean, vault?: boolean}} options
 */
export async function requireIsolation(pool, {accounts = false, vault = false} = {}) {
  try {
    await verifyRestrictedRole(pool, {accounts, vault});
  } catch (error) {
    if (!vault) throw error;
    throw new ConfigError('The vault will not start: the database role can bypass row-level security. Run the server as a login role that owns nothing and is neither a superuser nor BYPASSRLS (see deploy/accounts-role.sql).');
  }
}
