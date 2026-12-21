import {randomBytes} from 'node:crypto';
import {postgresFactors} from '../../src/server/factors.mjs';
import {postgresEnvironments} from '../../src/server/environments.mjs';
import {createKeyring, parseKeyFile} from '../../src/server/keyring.mjs';
import {migrate} from '../../src/server/migrations.mjs';
import {postgresSessions, sessionCookieName} from '../../src/server/sessions.mjs';
import {postgresStore} from '../../src/server/store.mjs';
import {postgresValues, sealContext} from '../../src/server/values.mjs';
import {boot} from './accounts-server.mjs';
import {freshDatabase} from './database.mjs';

export const actor = {kind: 'person', id: 'maintainer', label: 'maintainer'};
export const metricsToken = randomBytes(24).toString('hex');

/**
 * A database with the vault set up, one organization with the projects "billing" and "other", people of each role
 * (owner, maintainer, consumer, viewer, each with a session in `people`), a key file and the vault data modules.
 * With `http` it also starts a server; `as(who, path, method, body, headers)` calls it as that person.
 */
export async function vaultFixture({http = false} = {}) {
  const db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true, vault: true});
  const store = postgresStore(db.runtime());
  const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
  const values = postgresValues(store, keyring);
  const environments = postgresEnvironments(store);
  const sql = (text, args = []) => db.admin.query(text, args);
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('o1', 'acme', 'Acme')");
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w1', 'o1', 'payments')");
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('billing', 'o1', 'w1', 'billing'), ('other', 'o1', 'w1', 'other')");
  /** @type {Record<string, string>} */
  const people = {};
  for (const [name, role, workspaceRole] of [['owner', 'owner'], ['maintainer', 'member', 'maintainer'], ['consumer', 'member', 'consumer'], ['viewer', 'member', 'viewer']]) {
    await sql('INSERT INTO envsync_users(id, name) VALUES ($1, $2)', [name, name]);
    await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('o1', $1, $2)", [name, role]);
    if (workspaceRole) await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('w1', 'o1', $1, $2)", [name, workspaceRole]);
    people[name] = await postgresSessions(store).create(name);
  }
  const app = http ? await boot(store, {vault: {environments, values}, factors: postgresFactors(store, keyring), metricsToken, projects: new Map([['billing', {reader: 'r'.repeat(32), writer: 'w'.repeat(32)}]])}) : null;
  return {
    db, store, keyring, values, environments, people, app,
    /** Makes an environment of "billing" and returns it. */
    make: async name => (await environments.create('billing', {name, slug: name.toLowerCase().replaceAll(' ', '-')}, actor)).item,
    /** The stored rows of an environment, in entry order, as the owner role sees them. */
    rows: async slug => (await sql('SELECT v.key, v.sealed, v.position, v.environment_id FROM envsync_values v JOIN envsync_environments e ON e.id = v.environment_id WHERE e.slug = $1 ORDER BY v.position', [slug])).rows,
    /** The plain value of a stored row, opened for the name it is bound to (or `key`). */
    reads: (row, key = row.key) => keyring.open(row.sealed, sealContext('billing', row.environment_id, key)).toString(),
    /** Calls the server as a person (none for no cookie). */
    as(who, path, method = 'GET', body = undefined, headers = {}) {
      if (!app) throw new Error('Start the fixture with http.');
      app.jar.clear();
      if (who) app.jar.set(sessionCookieName, people[who]);
      return method === 'GET' ? app.get(path) : app.send(method, path, body, headers);
    },
  };
}
