import {createRouteRunner} from './api-routes.mjs';

const maxOrganizations = 50;
const maxProjects = 200;
const maxNames = 20;

/**
 * The people who can open each project the caller can open, for the avatar stacks on the directory: names only, with the
 * count of everyone. One transaction opens only the caller's own memberships, then one organization at a time, so row
 * policies keep every read inside an organization the caller belongs to: nobody from another organization is ever read.
 * The rule is the one for opening a project (and for the project's own people list): the owner and administrators reach
 * every project, a workspace member reaches an unrestricted one, and a restricted one only when listed for it.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresProjectPeople(store) {
  return {
    /** @param {string} userId @returns {Promise<{items: {project: string, names: string[], count: number}[], truncated: boolean}>} */
    forPerson: userId => store.within({'envsync.user': userId}, async client => {
      const {rows: found} = await client.query('SELECT organization_id AS id, role FROM envsync_members WHERE user_id = $1 ORDER BY organization_id LIMIT $2', [userId, maxOrganizations + 1]);
      /** @type {Map<string, {project: string, names: string[], count: number}>} */
      const byProject = new Map();
      let truncated = found.length > maxOrganizations;
      for (const {id, role} of found.slice(0, maxOrganizations)) {
        await client.query("SELECT set_config('envsync.organization', $1, true)", [id]);
        // Everyone who reaches each project the caller reaches, one row per person, by name.
        const {rows} = await client.query(`
          WITH visible AS (
            SELECT p.id, p.name, p.organization_id, p.workspace_id, p.restricted FROM envsync_projects p
            WHERE p.organization_id = $2 AND ($3::boolean
              OR (EXISTS (SELECT 1 FROM envsync_workspace_members w WHERE w.workspace_id = p.workspace_id AND w.user_id = $1)
                AND (NOT p.restricted OR EXISTS (SELECT 1 FROM envsync_project_people q
                  WHERE q.project_id = p.id AND q.workspace_id = p.workspace_id AND q.user_id = $1))))
            ORDER BY p.name, p.id LIMIT $4)
          SELECT v.id AS project, coalesce(nullif(u.name, ''), 'Unnamed person') AS name
          FROM visible v
          JOIN envsync_members m ON m.organization_id = v.organization_id
          JOIN envsync_users u ON u.id = m.user_id
          WHERE m.role IN ('owner', 'administrator')
            OR EXISTS (SELECT 1 FROM envsync_workspace_members w WHERE w.workspace_id = v.workspace_id AND w.user_id = m.user_id
              AND (NOT v.restricted OR EXISTS (SELECT 1 FROM envsync_project_people q
                WHERE q.project_id = v.id AND q.workspace_id = v.workspace_id AND q.user_id = w.user_id)))
          ORDER BY v.name, v.id, u.name, u.id`, [userId, id, role !== 'member', maxProjects + 1]);
        for (const row of rows) {
          if (byProject.size >= maxProjects && !byProject.has(row.project)) { truncated = true; continue; }
          const entry = byProject.get(row.project) ?? {project: row.project, names: [], count: 0};
          entry.count += 1;
          if (entry.names.length < maxNames) entry.names.push(row.name);
          byProject.set(row.project, entry);
        }
      }
      return {items: [...byProject.values()], truncated};
    }),
  };
}

/**
 * `GET /v1/me/project-people` for signed-in people: who can open each project the person can open, as names. Accounts mode only.
 * @param {{data: ReturnType<typeof postgresProjectPeople>, sessions: any, origin: string, trustedProxies?: any, limits?: any}} options
 */
export function createProjectPeopleApi({data, sessions, origin, trustedProxies, limits}) {
  return createRouteRunner({routes: [{
    method: 'GET', pattern: /^\/v1\/me\/project-people$/, body: false, spend: 'projectPeople',
    async run({userId, done}) { done(200, await data.forPerson(userId)); },
  }], sessions, origin, trustedProxies, limits});
}
