import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {projectDirectory} from '../access.mjs';
import {postgresKeys} from './access-keys.mjs';
import {createAccounts, liveSubjects, postgresPeople} from './accounts.mjs';
import {postgresFactors} from './factors.mjs';
import {postgresPasskeys} from './passkeys.mjs';
import {postgresDirectory, refuseDeletedProjects, seedProjects} from './directory.mjs';
import {postgresEnvironments} from './environments.mjs';
import {postgresValues} from './values.mjs';
import {postgresHandoffs} from './handoffs.mjs';
import {createSignedInApi} from './signed-in-api.mjs';
import {createOIDC} from './oidc.mjs';
import {createPasswordHasher} from './passwords.mjs';
import {postgresSessions} from './sessions.mjs';
import {application} from './server.mjs';
import {runRetention} from './retention.mjs';
import {readProjects} from './report.mjs';
import {prepareKeys} from './key-checks.mjs';
import {ConfigError, migrate} from './migrations.mjs';
import {loadKeyring} from './keyring.mjs';
import {OperatorError, operatorCommands, runOperator} from './operator.mjs';
import {checkOidcOrigin, readSettings} from './settings.mjs';
import {requireIsolation, startupProblems} from './startup.mjs';
import {bundleMissingMessage, loadBundle} from './web-assets.mjs';
import {postgresStore} from './store.mjs';

async function start() {
  const {DATABASE_URL, ADMIN_DATABASE_URL, ENVSYNC_REQUIRE_RLS, ENVSYNC_RUNTIME_ROLE, ENVSYNC_PROJECTS_FILE, HOST = '127.0.0.1', PORT = '8080'} = process.env;
  const migrating = process.argv[2] === 'migrate';
  const operating = operatorCommands.includes(process.argv[2]);
  const databaseUrl = migrating || operating ? (ADMIN_DATABASE_URL || DATABASE_URL) : DATABASE_URL;
  if (!databaseUrl) throw new ConfigError(migrating || operating ? 'Set ADMIN_DATABASE_URL (or DATABASE_URL) to run ' + process.argv[2] + '.' : 'Set DATABASE_URL.');
  const pool = new pg.Pool({connectionString: databaseUrl, max: 10, statement_timeout: 5000});
  if (operating) {
    // Operator commands run with the owner role, never inside the server.
    try {
      const keyring = process.argv[2] === 'rekey' && process.env.ENVSYNC_KEYS_FILE ? await loadKeyring(process.env.ENVSYNC_KEYS_FILE) : null;
      await runOperator(process.argv.slice(2), pool, undefined, {keyring});
    } catch (error) {
      if (error?.code === '42P01') throw new ConfigError('Run migrate with ENVSYNC_ACCOUNTS=true first.');
      throw error;
    } finally {
      await pool.end();
    }
    return;
  }
  if (migrating) {
    try {
      const applied = await migrate(pool, undefined, {runtimeRole: ENVSYNC_RUNTIME_ROLE || undefined, accounts: process.env.ENVSYNC_ACCOUNTS?.trim().toLowerCase() === 'true', vault: process.env.ENVSYNC_VAULT?.trim().toLowerCase() === 'true'});
      console.log(applied.length ? 'EnvSync applied migrations: ' + applied.join(', ') + '.' : 'EnvSync database is up to date.');
      if (ENVSYNC_RUNTIME_ROLE) console.log('EnvSync granted database access to role ' + ENVSYNC_RUNTIME_ROLE + '.');
    } finally {
      await pool.end();
    }
    return;
  }

  const settings = readSettings(process.env);
  // Only accounts mode may run without a projects file, because projects then live in the database.
  if (!ENVSYNC_PROJECTS_FILE && !settings.accounts) throw new ConfigError('Set ENVSYNC_PROJECTS_FILE.');
  const port = Number(PORT);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a number from 1 to 65535.');
  const projectsText = ENVSYNC_PROJECTS_FILE ? await readFile(ENVSYNC_PROJECTS_FILE, 'utf8') : null;
  const projects = projectsText ? readProjects(projectsText) : new Map();
  pool.on('error', () => console.error('EnvSync database connection failed.'));
  const problems = await startupProblems(pool, undefined, {accounts: settings.accounts, vault: settings.vault});
  if (problems.length) {
    for (const line of problems) console.error('EnvSync: ' + line);
    process.exit(1);
  }
  if (ENVSYNC_REQUIRE_RLS === 'true' || settings.vault) await requireIsolation(pool, {accounts: settings.accounts, vault: settings.vault});
  const {trustedProxies} = settings;
  const store = postgresStore(pool);
  // The key file seals authenticator secrets. Without one, accounts mode runs with authenticator setup off.
  const keyring = settings.accounts ? await prepareKeys(store, {path: process.env.ENVSYNC_KEYS_FILE ?? '', vault: settings.vault}) : null;
  if (settings.accounts && !keyring) console.log('EnvSync has no key file, so authenticator setup is off. Set ENVSYNC_KEYS_FILE to turn it on.');
  // A project deleted from the dashboard stays deleted whatever the file still holds, with accounts on or off.
  for (const line of await refuseDeletedProjects(store, projects)) console.warn('EnvSync warning: ' + line);
  // Projects in the file become projects in the database once, without credentials; see seedProjects.
  if (settings.accounts && projectsText) {
    const seeded = await seedProjects(store, projectDirectory(projectsText));
    if (seeded.length) console.log('EnvSync added ' + seeded.length + ' project(s) from the projects file to the directory.');
  }
  const handoffs = settings.accounts ? postgresHandoffs(store) : undefined;
  // One job for every project in the database, not only those in the projects file.
  const retention = setInterval(() => { void runRetention(store, undefined, {accounts: settings.accounts, handoffs}); }, 3600000);
  retention.unref();
  // The dashboard is the built bundle; without it the API still runs and the page is not found.
  const assets = await loadBundle();
  if (!assets.size) console.warn(bundleMissingMessage);
  let oidc;
  let accounts;
  const people = postgresPeople(store);
  const sessions = postgresSessions(store);
  const factors = postgresFactors(store, keyring, undefined, settings.accounts ? postgresPasskeys(store, {origin: /** @type {string} */ (settings.origin)}) : undefined);
  if (process.env.ENVSYNC_OIDC_FILE) {
    const config = JSON.parse(await readFile(process.env.ENVSYNC_OIDC_FILE, 'utf8'));
    if (settings.accounts) checkOidcOrigin(config, /** @type {string} */ (settings.origin));
    oidc = createOIDC(config, process.env.ENVSYNC_OIDC_SECRET, projects, undefined, undefined, {
      accounts: settings.accounts,
      subjects: settings.accounts ? liveSubjects(sessions, people, config.issuer) : undefined,
      onSignIn: settings.accounts ? (claims, request, flow) => accounts.oidcSignIn(claims, request, flow) : undefined,
    });
  }
  accounts = settings.accounts ? createAccounts({
    people, sessions, factors, hasher: createPasswordHasher(), limits: store.limits,
    origin: /** @type {string} */ (settings.origin), trustedProxies, signup: settings.signup, landing: settings.landing,
    onSignOut: request => oidc?.endSession(request), listed: subject => oidc?.listed(subject) ?? false, oidc,
  }) : undefined;
  const vault = settings.vault && keyring ? {environments: postgresEnvironments(store), values: postgresValues(store, keyring)} : undefined;
  const server = application({
    store, projects, assets, oidc, metricsToken: process.env.ENVSYNC_METRICS_TOKEN || undefined,
    limits: store.limits, trustedProxies, accounts,
    directory: settings.accounts ? postgresDirectory(store) : undefined,
    keys: settings.accounts ? postgresKeys(store) : undefined,
    vault,
    organizations: settings.accounts ? createSignedInApi({store, sessions, origin: /** @type {string} */ (settings.origin), trustedProxies, factors, people, stored: vault?.environments.stored, publicHandoff: settings.publicHandoff}) : undefined,
  });
  server.on('error', () => {
    console.error('EnvSync could not start listening.');
    process.exit(1);
  });
  server.listen(port, HOST, () => console.log('EnvSync metadata API listening.'));
  function shutDown() {
    clearInterval(retention);
    server.close(() => {
      pool.end().catch(() => { process.exitCode = 1; });
    });
  }
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
}

start().catch(error => {
  console.error(error instanceof ConfigError || error instanceof OperatorError ? 'EnvSync: ' + error.message
    : 'EnvSync could not start. Check database access, migrations, and project credentials.');
  process.exit(1);
});
