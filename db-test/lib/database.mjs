import {randomBytes} from 'node:crypto';
import pg from 'pg';

/** Superuser connection string of a throwaway PostgreSQL server, set by CI or by the developer. */
export function adminUrl() {
  const url = process.env.ENVSYNC_TEST_DATABASE_URL;
  if (!url) throw new Error('Set ENVSYNC_TEST_DATABASE_URL to a disposable PostgreSQL server (superuser). See CONTRIBUTING.md.');
  return url;
}

function withDatabase(url, database, user, password) {
  const next = new URL(url);
  next.pathname = '/' + database;
  if (user) {
    next.username = user;
    next.password = password;
  }
  return next.href;
}

/**
 * Creates an empty database (and optionally a restricted login role) and
 * returns pools plus a `drop` cleanup. Names are random and prefixed so
 * nothing else on the server is touched.
 */
export async function freshDatabase({role = false, roleStyle = 'plain'} = {}) {
  const base = adminUrl();
  const suffix = randomBytes(6).toString('hex');
  const name = 'envsync_dbtest_' + suffix;
  const roleName = (roleStyle === 'hyphen' ? 'envsync-dbtest-app-' : 'envsync_dbtest_role_') + suffix;
  const password = randomBytes(12).toString('hex');
  const control = new pg.Client({connectionString: base});
  await control.connect();
  await control.query(`CREATE DATABASE ${name}`);
  if (role) await control.query(`CREATE ROLE "${roleName}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
  const pools = [];
  const open = (user, extra = {}) => {
    const pool = new pg.Pool({connectionString: withDatabase(base, name, user, user && password), max: 8, ...extra});
    pool.on('error', () => {});
    pools.push(pool);
    return pool;
  };
  return {
    name, roleName,
    admin: open(),
    adminUrl: withDatabase(base, name),
    runtimeUrl: withDatabase(base, name, roleName, password),
    runtime: (extra = {}) => open(roleName, extra),
    async drop() {
      await Promise.allSettled(pools.map(pool => pool.end()));
      await control.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      if (role) await control.query(`DROP ROLE IF EXISTS "${roleName}"`);
      await control.end();
    },
  };
}
