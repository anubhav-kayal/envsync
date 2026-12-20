import {randomUUID} from 'node:crypto';
import {recordOrganizationEvent} from './activity.mjs';
import {eraseProjects} from './erase.mjs';
import {organizationWork} from './organizations.mjs';
import {personPrincipal} from './principal.mjs';

/** The roles a workspace member can hold. Owners and administrators of the organization reach every workspace without one. */
export const workspaceRoles = ['maintainer', 'consumer', 'viewer'];

/** Another workspace of the organization has this name. */
export class NameInUse extends Error {}

/** A description: up to 500 characters, line breaks allowed, no other control characters. An empty one is valid. Null when it is not. */
export function cleanDescription(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return [...text].length <= 500 && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text) ? text : null;
}

const nameTaken = error => error?.code === '23505' && String(error.constraint).includes('name');

/**
 * The helper workspace and project work is built from: runs `work` for a workspace named by id alone. It finds the
 * workspace's organization, then the person's role in both, and answers `{decision: 'hide'}` for anyone who may not
 * see it. When `action` is given the person's role must also allow it. `work` gets the workspace row, the role and
 * the principal to record.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function workspaceWork(store) {
  const {decide} = organizationWork(store);
  /** The role the person has in a workspace: their organization role when it is a high one, else their place in it. */
  const roleIn = async (client, workspace, userId, organizationRole) => {
    if (organizationRole !== 'member') return organizationRole;
    const {rows: [place]} = await client.query('SELECT role FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspace, userId]);
    return place?.role ?? null;
  };
  /** Runs `work` for a workspace named by id alone: finds its organization, then the person's role in both. */
  const inWorkspace = (userId, id, action, work) => store.within({'envsync.user': userId, 'envsync.workspace': id}, async client => {
    const {rows: [space]} = await client.query('SELECT organization_id AS "organizationId", name, description FROM envsync_workspaces WHERE id = $1', [id]);
    if (!space) return {decision: 'hide'};
    await client.query("SELECT set_config('envsync.organization', $1, true)", [space.organizationId]);
    const {rows: [member]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [space.organizationId, userId]);
    if (!member) return {decision: 'hide'};
    const role = await roleIn(client, id, userId, member.role);
    if (!role) return {decision: 'hide'};
    if (action) {
      const decision = decide(role, action);
      if (decision !== 'allow') return {decision};
    }
    const {rows: [person]} = await client.query('SELECT name FROM envsync_users WHERE id = $1', [userId]);
    return work(client, {space, role, actor: personPrincipal(userId, person?.name)});
  });
  return {inWorkspace};
}

/**
 * Workspaces and the people in them. A person reaches a workspace as owner or administrator of its
 * organization, or as a member listed in it; anyone else is told it does not exist. The caller's role is read
 * in the same transaction as the change. Results are `{decision}` (allow, hide, forbid) plus what was asked for,
 * or `{problem: 'target'}` when the person to add is not an ordinary member of the organization.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresWorkspaces(store) {
  const {inOrganization, decide} = organizationWork(store);
  const {inWorkspace} = workspaceWork(store);
  const event = (id, name, action, detail) => ({action, subject: {kind: 'workspace', id, label: name}, detail});
  const shape = (row, role) => ({id: row.id, organizationId: row.organizationId, name: row.name, description: row.description, role});
  return {
    /** The workspaces the person can open in an organization: all of them for owners and administrators. */
    list: (userId, organization) => inOrganization(userId, organization, async (client, {role}) => {
      if (!role) return {decision: 'hide'};
      const {rows} = await client.query(`SELECT w.id, w.organization_id AS "organizationId", w.name, w.description, p.role AS place
        FROM envsync_workspaces w LEFT JOIN envsync_workspace_members p ON p.workspace_id = w.id AND p.user_id = $2
        WHERE w.organization_id = $1 AND ($3 OR p.role IS NOT NULL) ORDER BY w.name, w.id`, [organization, userId, role !== 'member']);
      return {decision: 'allow', items: rows.map(row => shape(row, role === 'member' ? row.place : role))};
    }),

    /** One workspace the person can open. */
    get: (userId, id) => inWorkspace(userId, id, null, async (_client, {space, role}) => ({decision: 'allow', item: shape({...space, id}, role)})),

    /** Makes a workspace in the organization (owners and administrators). Throws NameInUse. */
    async create(userId, organization, {name, description}, from = null) {
      try {
        return await inOrganization(userId, organization, async (client, {role, actor}) => {
          if (!role) return {decision: 'hide'};
          const decision = decide(role, 'workspace.manage');
          if (decision !== 'allow') return {decision};
          const id = randomUUID();
          await client.query('INSERT INTO envsync_workspaces(id, organization_id, name, description) VALUES ($1, $2, $3, $4)', [id, organization, name, description]);
          await recordOrganizationEvent(client, organization, {actor, ...event(id, name, 'workspace.created', {}), address: from});
          return {decision: 'allow', item: shape({id, organizationId: organization, name, description}, role)};
        });
      } catch (error) {
        throw nameTaken(error) ? new NameInUse() : error;
      }
    },

    /** Renames a workspace or changes its description. Throws NameInUse. */
    async update(userId, id, changes, from = null) {
      try {
        return await inWorkspace(userId, id, 'workspace.manage', async (client, {space, role, actor}) => {
          const name = changes.name ?? space.name;
          const description = changes.description ?? space.description;
          await client.query('UPDATE envsync_workspaces SET name = $2, description = $3 WHERE id = $1', [id, name, description]);
          await recordOrganizationEvent(client, space.organizationId, {actor, ...event(id, name, 'workspace.updated', {from: space.name}), address: from});
          return {decision: 'allow', item: shape({id, organizationId: space.organizationId, name, description}, role)};
        });
      } catch (error) {
        throw nameTaken(error) ? new NameInUse() : error;
      }
    },

    /** Deletes a workspace and every project in it, with their data (administrators and the owner). */
    remove: (userId, id, from = null) => inWorkspace(userId, id, 'workspace.manage', async (client, {space, actor}) => {
      const projects = await eraseProjects(client, space.organizationId, id);
      await client.query('DELETE FROM envsync_workspaces WHERE id = $1', [id]);
      await recordOrganizationEvent(client, space.organizationId, {actor, ...event(id, space.name, 'workspace.deleted', {projects}), address: from});
      return {decision: 'allow'};
    }),

    /** Everyone listed in the workspace. Owners and administrators may look. */
    members: (userId, id) => inWorkspace(userId, id, 'workspace.manage', async client => {
      const {rows} = await client.query(`SELECT p.user_id AS "userId", u.name, coalesce(u.email, u.sign_in_email) AS email, p.role
        FROM envsync_workspace_members p JOIN envsync_users u ON u.id = p.user_id WHERE p.workspace_id = $1 ORDER BY u.name, p.user_id`, [id]);
      return {decision: 'allow', items: rows};
    }),

    /** Puts an ordinary member of the organization in the workspace with a role, or changes their role. */
    setMember: (userId, id, target, role, from = null) => inWorkspace(userId, id, 'workspace.manage', async (client, {space, actor}) => {
      const {rows: [member]} = await client.query('SELECT role FROM envsync_members WHERE organization_id = $1 AND user_id = $2 FOR SHARE', [space.organizationId, target]);
      if (member?.role !== 'member') return {problem: 'target'};
      await client.query(`INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`, [id, space.organizationId, target, role]);
      await recordOrganizationEvent(client, space.organizationId, {actor, ...event(id, space.name, 'workspace.member_set', {user: target, role}), address: from});
      return {decision: 'allow'};
    }),

    /** Takes a person out of the workspace, and with them their place on its restricted projects. */
    removeMember: (userId, id, target, from = null) => inWorkspace(userId, id, 'workspace.manage', async (client, {space, actor}) => {
      const {rowCount} = await client.query('DELETE FROM envsync_workspace_members WHERE workspace_id = $1 AND user_id = $2', [id, target]);
      if (!rowCount) return {problem: 'target'};
      await recordOrganizationEvent(client, space.organizationId, {actor, ...event(id, space.name, 'workspace.member_removed', {user: target}), address: from});
      return {decision: 'allow'};
    }),
  };
}
