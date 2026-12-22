import {randomUUID} from 'node:crypto';
import {ConfigError} from './migrations.mjs';
import {addressFromName, cleanAddress} from './organizations.mjs';

// Arbitrary constant naming the seeding lock, so two servers starting together seed one after the other.
const lockKey = 7458319002;

/** The address an organization has when it is made from a name in the projects file: the name when it is one, else a slug of it. */
export const addressOf = name => cleanAddress(name) ?? addressFromName(name) ?? 'organization';

/**
 * Copies the projects file into the database, once per project. Each project goes into its organization
 * and workspace (made when missing) without any credential, and is recorded in envsync_seeded_projects.
 * A recorded project is never touched again, so one that was deleted or moved stays deleted or moved.
 * An organization is the file's only if seeding made it: one a person made with the same address is never filled, and stops startup.
 * A file id that already belongs to a project made in the dashboard is a mistake in the file, and stops startup.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {{id: string, organization: string, workspace: string}[]} directory
 * @returns {Promise<string[]>} the ids seeded by this call
 */
export function seedProjects(store, directory) {
  return store.within({'envsync.seed': 'on'}, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [lockKey]);
    const seeded = [];
    for (const {id, organization, workspace} of directory) {
      const done = await client.query('SELECT 1 FROM envsync_seeded_projects WHERE file_project_id = $1', [id]);
      if (done.rowCount) continue;
      // A deleted project's id is never used again, so a file that still names one does not bring it back.
      if ((await client.query('SELECT 1 FROM envsync_project_tombstones WHERE project_id = $1', [id])).rowCount) continue;
      const clash = await client.query('SELECT 1 FROM envsync_projects WHERE id = $1', [id]);
      if (clash.rowCount) {
        throw new ConfigError('Project ' + id + ' in the projects file has the same id as a project made in the dashboard. Rename it in the file.');
      }
      const address = addressOf(organization);
      // Only an organization this file made may take its projects. One a person made with the same address is not it.
      let {rows: [org]} = await client.query('SELECT organization_id AS id FROM envsync_seeded_organizations WHERE address = $1', [address]);
      if (!org) {
        const fresh = randomUUID();
        const made = await client.query('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $2, $3) ON CONFLICT (address) DO NOTHING', [fresh, address, organization]);
        if (!made.rowCount) {
          throw new ConfigError('Organization ' + organization + ' in the projects file has the address ' + address + ', which another organization already has. Rename it in the file, or ask that organization to change its address.');
        }
        await client.query('INSERT INTO envsync_seeded_organizations(address, organization_id) VALUES ($1, $2)', [address, fresh]);
        org = {id: fresh};
      }
      await client.query('INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ($1, $2, $3) ON CONFLICT (organization_id, name) DO NOTHING',
        [randomUUID(), org.id, workspace]);
      const {rows: [space]} = await client.query('SELECT id FROM envsync_workspaces WHERE organization_id = $1 AND name = $2', [org.id, workspace]);
      await client.query('INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ($1, $2, $3, $1)', [id, org.id, space.id]);
      await client.query('INSERT INTO envsync_seeded_projects(file_project_id) VALUES ($1)', [id]);
      seeded.push(id);
    }
    return seeded;
  });
}

/**
 * What a person may do on a project, read from the directory. Everything is read in one transaction that opens
 * only the person's own membership rows and that one project, so a project they cannot see is simply not found.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresDirectory(store) {
  return {
    /**
     * Whether credentials from the projects file may still open this project. They may not once the project was
     * deleted, so a stale credential cannot reach (or later recreate) it. A project the directory has never heard of
     * keeps today's behaviour.
     * @param {string} project
     */
    acceptsFileCredentials: project => store.within({'envsync.project': project}, async client => {
      const {rows: [found]} = await client.query('SELECT accept_file_credentials AS accepted FROM envsync_projects WHERE id = $1', [project]);
      if (found) return found.accepted;
      const {rows: [seeded]} = await client.query('SELECT deleted_at AS "deletedAt" FROM envsync_seeded_projects WHERE file_project_id = $1', [project]);
      if (seeded?.deletedAt) return false;
      return !(await client.query('SELECT 1 FROM envsync_project_tombstones WHERE project_id = $1', [project])).rowCount;
    }),

    /**
     * Whether the organization of a project, one the person belongs to, requires a second factor and they have none. A personal access key of
     * such a person does not work there; their other access is not touched.
     * @param {string} userId
     * @param {string} project
     */
    lacksRequiredFactor: (userId, project) => store.within({'envsync.user': userId, 'envsync.project': project}, async client => {
      const {rows: [found]} = await client.query(`SELECT o.require_second_factor AS required, u.has_factor AS "hasFactor"
        FROM envsync_projects p JOIN envsync_organizations o ON o.id = p.organization_id JOIN envsync_members m ON m.organization_id = o.id AND m.user_id = $1 JOIN envsync_users u ON u.id = $1 WHERE p.id = $2`, [userId, project]);
      return Boolean(found?.required && !found.hasFactor);
    }),

    /**
     * The person's role on the project and their name, or null when they cannot see it (or it does not exist).
     * Owners and administrators of its organization see every project; a member has their workspace role, and a
     * restricted project needs them to be listed for it.
     * @param {string} userId
     * @param {string} project
     * @returns {Promise<{role: import('./authorize.mjs').Role, name: string} | null>}
     */
    roleOf: (userId, project) => store.within({'envsync.user': userId, 'envsync.project': project}, async client => {
      const {rows: [found]} = await client.query('SELECT organization_id AS "organizationId", workspace_id AS "workspaceId", restricted FROM envsync_projects WHERE id = $1', [project]);
      if (!found) return null;
      const {rows: [member]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [found.organizationId, userId]);
      if (!member) return null;
      const {rows: [person]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
      const name = person?.name ?? '';
      if (member.role !== 'member') return {role: member.role, name};
      const {rows: [place]} = await client.query('SELECT role FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = $2', [found.workspaceId, userId]);
      if (!place) return null;
      if (found.restricted) {
        const {rowCount} = await client.query('SELECT 1 FROM envsync_project_people WHERE project_id = $1 AND workspace_id = $2 AND user_id = $3', [project, found.workspaceId, userId]);
        if (!rowCount) return null;
      }
      return {role: place.role, name};
    }),
  };
}

/**
 * Which of these project ids of the projects file were deleted, by their tombstones. Works in today's mode too: a database
 * that has no tombstone table, or whose role may not read it, has none to report.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {string[]} ids
 * @returns {Promise<string[]>}
 */
export async function tombstonedProjects(store, ids) {
  if (!ids.length) return [];
  try {
    return await store.within({'envsync.tombstones': 'check'}, async client => {
      const {rows} = await client.query('SELECT project_id AS id FROM envsync_project_tombstones WHERE project_id = ANY($1::text[]) ORDER BY project_id', [ids]);
      return rows.map(row => row.id);
    });
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    // The table is absent before accounts mode ever ran. When it exists but the runtime role cannot read it, the check is off: say so.
    if (code === '42501') console.error('EnvSync warning: cannot read deleted-project records, so deleted projects are not refused; run migrate with ENVSYNC_RUNTIME_ROLE.');
    if (code === '42P01' || code === '42501') return [];
    throw error;
  }
}

/**
 * Takes the projects of the projects file that were deleted out of `projects`, so their credentials are refused, and
 * returns the warning lines that name each. Projects not in the file are not affected.
 * @param {Parameters<typeof tombstonedProjects>[0]} store
 * @param {Map<string, any>} projects
 * @returns {Promise<string[]>}
 */
export async function refuseDeletedProjects(store, projects) {
  const gone = await tombstonedProjects(store, [...projects.keys()]);
  for (const id of gone) projects.delete(id);
  return gone.map(id => 'The projects file still lists project ' + id + ', which was deleted. Its credentials are refused and it is not brought back. Remove it from the file.');
}
