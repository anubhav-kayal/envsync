// Deleting a project removes everything the server keeps for it, in the caller's transaction, so a failure
// leaves it whole. The activity log stays: it is the record of who deleted it, and a tombstone stays so the id is never reused.

/** The project-scoped tables whose rows are deleted with the project (the audit events go with their scans). */
export const projectTables = ['envsync_scans', 'envsync_inventory', 'envsync_deployments', 'envsync_policies'];

/**
 * Deletes a project's data and its directory row, and records a project of the projects file as deleted so
 * starting the server again does not bring it back and its file credentials stop working.
 * `client` must have its organization scope set. Returns the project's name, or null when there is no such project.
 * @param {import('pg').PoolClient} client
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function eraseProject(client, id) {
  await client.query("SELECT set_config('envsync.project', $1, true)", [id]);
  const {rows: [found]} = await client.query('SELECT name FROM envsync_projects WHERE id = $1 FOR UPDATE', [id]);
  if (!found) return null;
  for (const table of projectTables) await client.query(`DELETE FROM ${table} WHERE project = $1`, [id]);
  await client.query('INSERT INTO envsync_project_tombstones(project_id) VALUES ($1) ON CONFLICT (project_id) DO NOTHING', [id]);
  await client.query('UPDATE envsync_seeded_projects SET deleted_at = now() WHERE file_project_id = $1 AND deleted_at IS NULL', [id]);
  await client.query('DELETE FROM envsync_projects WHERE id = $1', [id]);
  return found.name;
}

/**
 * Deletes the projects of a workspace, or of the whole organization when `workspace` is null.
 * @param {import('pg').PoolClient} client
 * @param {string} organization
 * @param {string | null} workspace
 * @returns {Promise<number>} how many projects were deleted
 */
export async function eraseProjects(client, organization, workspace) {
  const {rows} = await client.query('SELECT id FROM envsync_projects WHERE organization_id = $1 AND ($2::text IS NULL OR workspace_id = $2) ORDER BY id FOR UPDATE', [organization, workspace]);
  for (const {id} of rows) await eraseProject(client, id);
  return rows.length;
}
