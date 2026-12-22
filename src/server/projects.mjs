import {randomBytes} from 'node:crypto';
import {recordOrganizationEvent} from './activity.mjs';
import {eraseProject} from './erase.mjs';
import {addressFromName, organizationWork} from './organizations.mjs';
import {personPrincipal} from './principal.mjs';
import {workspaceWork} from './workspaces.mjs';

const shape = (row, role) => ({id: row.id, organizationId: row.organizationId, workspaceId: row.workspaceId, name: row.name, description: row.description, restricted: row.restricted, fileCredentials: row.fileCredentials ?? true, role});
const columns = 'p.id, p.organization_id AS "organizationId", p.workspace_id AS "workspaceId", p.name, p.description, p.restricted, p.accept_file_credentials AS "fileCredentials"';

/** A project id from its name: "Billing API" becomes "billing-api-3fa91c". The random end keeps two projects of one name apart. */
export const projectIdFrom = name => (addressFromName(name) ?? 'project').slice(0, 60).replace(/[._-]+$/, '') + '-' + randomBytes(3).toString('hex');

/**
 * The helper project work is built from: runs `work` for a project named by id alone. A person reaches a project
 * as owner or administrator of its organization, or as a member of its workspace, and for a restricted project
 * only when listed for it. Anyone else gets `{decision: 'hide'}`, exactly as for a project that does not exist.
 * When `action` is given the person's role must also allow it.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function projectWork(store) {
  const {decide} = organizationWork(store);
  return {
    inProject: (userId, id, action, work) => store.within({'envsync.user': userId, 'envsync.project': id}, async client => {
      const {rows: [found]} = await client.query(`SELECT ${columns} FROM envsync_projects p WHERE p.id = $1`, [id]);
      if (!found) return {decision: 'hide'};
      await client.query("SELECT set_config('envsync.organization', $1, true)", [found.organizationId]);
      const {rows: [member]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [found.organizationId, userId]);
      if (!member) return {decision: 'hide'};
      let role = member.role;
      if (role === 'member') {
        const {rows: [place]} = await client.query('SELECT role FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = $2', [found.workspaceId, userId]);
        if (!place) return {decision: 'hide'};
        role = place.role;
        if (found.restricted) {
          const {rowCount} = await client.query('SELECT 1 FROM envsync_project_people WHERE project_id = $1 AND workspace_id = $2 AND user_id = $3', [id, found.workspaceId, userId]);
          if (!rowCount) return {decision: 'hide'};
        }
      }
      if (action) {
        const decision = decide(role, action);
        if (decision !== 'allow') return {decision};
        // A change locks the row, so it is made on the project as it is now, not as it was read.
        await client.query('SELECT 1 FROM envsync_projects WHERE id = $1 FOR UPDATE', [id]);
      }
      const {rows: [person]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
      return work(client, {project: found, role, actor: personPrincipal(userId, person?.name)});
    }),
  };
}

/**
 * Projects made in the dashboard. Maintainers of a workspace, and owners and administrators, make and edit them.
 * Results are `{decision, item | items}`.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 * @param {(name: string) => string} [newId] makes the id of a new project; tests replace it
 */
export function postgresProjects(store, newId = projectIdFrom) {
  const {inWorkspace} = workspaceWork(store);
  const {inProject} = projectWork(store);
  const subject = (project, name) => ({kind: 'project', id: project, label: name});

  return {
    /** The projects of a workspace the person can open: a member does not see a restricted one they are not listed for. */
    list: (userId, workspace) => inWorkspace(userId, workspace, null, async (client, {space, role}) => {
      const {rows} = await client.query(`SELECT ${columns} FROM envsync_projects p WHERE p.workspace_id = $1
        AND (NOT p.restricted OR $2 OR EXISTS (SELECT 1 FROM envsync_project_people q WHERE q.project_id = p.id AND q.workspace_id = p.workspace_id AND q.user_id = $3))
        ORDER BY p.name, p.id`, [workspace, ['owner', 'administrator'].includes(role), userId]);
      return {decision: 'allow', items: rows.map(row => shape({...row, organizationId: space.organizationId}, role))};
    }),

    /** One project the person can open. */
    get: (userId, id) => inProject(userId, id, null, async (_client, {project, role}) => ({decision: 'allow', item: shape(project, role)})),

    /** Makes a project in a workspace. Its id is made from its name, and is never one the projects file has used or a deleted project had. */
    create: (userId, workspace, {name, description}, from = null) => inWorkspace(userId, workspace, 'project.write', async (client, {space, role, actor}) => {
      let id = newId(name);
      for (;;) {
        await client.query("SELECT set_config('envsync.project', $1, true)", [id]);
        const {rowCount} = await client.query('SELECT 1 FROM envsync_projects WHERE id = $1 UNION ALL SELECT 1 FROM envsync_seeded_projects WHERE file_project_id = $1 UNION ALL SELECT 1 FROM envsync_project_tombstones WHERE project_id = $1', [id]);
        if (!rowCount) break;
        id = newId(name);
      }
      await client.query('INSERT INTO envsync_projects(id, organization_id, workspace_id, name, description) VALUES ($1, $2, $3, $4, $5)', [id, space.organizationId, workspace, name, description]);
      await recordOrganizationEvent(client, space.organizationId, {actor, action: 'project.created', subject: subject(id, name), detail: {workspace}, address: from});
      return {decision: 'allow', item: shape({id, organizationId: space.organizationId, workspaceId: workspace, name, description, restricted: false}, role)};
    }),

    /** Renames a project or changes its description. */
    update: (userId, id, changes, from = null) => inProject(userId, id, 'project.write', async (client, {project, role, actor}) => {
      const name = changes.name ?? project.name;
      const description = changes.description ?? project.description;
      await client.query('UPDATE envsync_projects SET name = $2, description = $3 WHERE id = $1', [id, name, description]);
      await recordOrganizationEvent(client, project.organizationId, {actor, action: 'project.updated', subject: subject(id, name), detail: {from: project.name}, address: from});
      return {decision: 'allow', item: shape({...project, name, description}, role)};
    }),

    /** Deletes a project with all its data (administrators and the owner). */
    remove: (userId, id, from = null) => inProject(userId, id, 'project.delete', async (client, {project, actor}) => {
      await eraseProject(client, id);
      await recordOrganizationEvent(client, project.organizationId, {actor, action: 'project.deleted', subject: subject(id, project.name), detail: {workspace: project.workspaceId}, address: from});
      return {decision: 'allow'};
    }),
  };
}
