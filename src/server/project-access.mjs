import {recordOrganizationEvent} from './activity.mjs';
import {projectWork} from './projects.mjs';

/**
 * Who may open a project, and where it lives. Owners and administrators change both; a restricted project is
 * opened by them and by the workspace members listed for it, and by nobody else. Results are `{decision}` plus
 * what was asked for, or `{problem: 'target'}` when the person or workspace named is not a valid choice.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresProjectAccess(store) {
  const {inProject} = projectWork(store);
  const subject = project => ({kind: 'project', id: project.id, label: project.name});
  const record = (client, project, actor, action, detail, from) => recordOrganizationEvent(client, project.organizationId, {actor, action, subject: subject(project), detail, address: from});

  return {
    /** Turns the restriction on or off. Turning it on lists nobody: only owners and administrators keep access until people are added. */
    setRestricted: (userId, id, restricted, from = null) => inProject(userId, id, 'project.restrict', async (client, {project, actor}) => {
      if (project.restricted !== restricted) {
        await client.query('UPDATE envsync_projects SET restricted = $2 WHERE id = $1', [id, restricted]);
        await record(client, project, actor, 'project.access_changed', {restricted}, from);
      }
      return {decision: 'allow', item: {id, restricted}};
    }),

    /**
     * Turns off (or back on) the credentials of the projects file for this project only. Off, they are refused
     * as if they were wrong, whatever the file says; access keys and people are not affected. Administrators and the owner.
     */
    setFileCredentials: (userId, id, accept, from = null) => inProject(userId, id, 'project.restrict', async (client, {project, actor}) => {
      if (project.fileCredentials !== accept) {
        await client.query('UPDATE envsync_projects SET accept_file_credentials = $2 WHERE id = $1', [id, accept]);
        await record(client, project, actor, 'project.file_credentials_changed', {accept}, from);
      }
      return {decision: 'allow', item: {id, fileCredentials: accept}};
    }),

    /** The workspace members listed for the project. */
    people: (userId, id) => inProject(userId, id, 'project.restrict', async (client, {project}) => {
      const {rows} = await client.query(`SELECT q.user_id AS "userId", u.name, coalesce(u.email, u.sign_in_email) AS email, w.role
        FROM envsync_project_people q JOIN envsync_users u ON u.id = q.user_id
        JOIN envsync_workspace_members w ON w.workspace_id = q.workspace_id AND w.user_id = q.user_id
        WHERE q.project_id = $1 AND q.workspace_id = $2 ORDER BY u.name, q.user_id`, [id, project.workspaceId]);
      return {decision: 'allow', items: rows};
    }),

    /** Lists a member of the project's workspace for it. Anyone else is `{problem: 'target'}`. */
    allow: (userId, id, target, from = null) => inProject(userId, id, 'project.restrict', async (client, {project, actor}) => {
      const {rows: [place]} = await client.query('SELECT 1 FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR SHARE', [project.workspaceId, target]);
      if (!place) return {problem: 'target'};
      const {rowCount} = await client.query(`INSERT INTO envsync_project_people(project_id, workspace_id, organization_id, user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [id, project.workspaceId, project.organizationId, target]);
      if (rowCount) await record(client, project, actor, 'project.person_added', {user: target}, from);
      return {decision: 'allow'};
    }),

    /** Takes a person off the project's list. */
    disallow: (userId, id, target, from = null) => inProject(userId, id, 'project.restrict', async (client, {project, actor}) => {
      const {rowCount} = await client.query('DELETE FROM envsync_project_people WHERE project_id = $1 AND user_id = $2', [id, target]);
      if (!rowCount) return {problem: 'target'};
      await record(client, project, actor, 'project.person_removed', {user: target}, from);
      return {decision: 'allow'};
    }),

    /**
     * Moves a project to another workspace of the same organization. Those listed for it who are also in the new
     * workspace stay listed; the rest lose their place, and the project keeps its restriction.
     */
    move: (userId, id, workspace, from = null) => inProject(userId, id, 'project.move', async (client, {project, actor}) => {
      const {rows: [target]} = await client.query('SELECT 1 FROM envsync_workspaces WHERE id = $1 AND organization_id = $2', [workspace, project.organizationId]);
      if (!target || workspace === project.workspaceId) return {problem: 'target'};
      await client.query(`DELETE FROM envsync_project_people q WHERE q.project_id = $1
        AND NOT EXISTS (SELECT 1 FROM envsync_workspace_members w WHERE w.workspace_id = $2 AND w.user_id = q.user_id)`, [id, workspace]);
      await client.query('UPDATE envsync_project_people SET workspace_id = $2 WHERE project_id = $1', [id, workspace]);
      await client.query('UPDATE envsync_projects SET workspace_id = $2 WHERE id = $1', [id, workspace]);
      await record(client, project, actor, 'project.moved', {from: project.workspaceId, to: workspace}, from);
      return {decision: 'allow'};
    }),
  };
}
