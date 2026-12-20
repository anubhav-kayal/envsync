import {randomUUID} from 'node:crypto';
import {ConfigError} from './migrations.mjs';

// Arbitrary constant naming the seeding lock, so two servers starting together seed one after the other.
const lockKey = 7458319002;

/** The address an organization has when it is made from a name in the projects file. */
export const addressOf = name => name.trim().toLowerCase();

/**
 * Copies the projects file into the database, once per project. Each project goes into its organization
 * and workspace (made when missing) without any credential, and is recorded in envsync_seeded_projects.
 * A recorded project is never touched again, so one that was deleted or moved stays deleted or moved.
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
      const clash = await client.query('SELECT 1 FROM envsync_projects WHERE id = $1', [id]);
      if (clash.rowCount) {
        throw new ConfigError('Project ' + id + ' in the projects file has the same id as a project made in the dashboard. Rename it in the file.');
      }
      const address = addressOf(organization);
      await client.query('INSERT INTO envsync_organizations(id, address, name) VALUES ($1, $2, $3) ON CONFLICT (address) DO NOTHING',
        [randomUUID(), address, organization]);
      const {rows: [org]} = await client.query('SELECT id FROM envsync_organizations WHERE address = $1', [address]);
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
