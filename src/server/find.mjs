import {createRouteRunner} from './api-routes.mjs';
import {buildMatrix} from './matrix.mjs';
import {filterRows} from './variables.mjs';

const maxOrganizations = 50;
const maxProjects = 200;
const maxResults = 50;
const maxMatches = 20;
const together = 8;

/**
 * The projects a person may open, read in one transaction that opens only their own memberships and then one
 * organization at a time. Owners and administrators see every project of an organization; a member sees those of
 * their workspaces, and a restricted one only when listed for it. This is the same rule as opening one project.
 * Returns `{projects, truncated}`; `truncated` says some projects were left out of the limit.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresVisibility(store) {
  return {
    /** @param {string} userId */
    projects: userId => store.within({'envsync.user': userId}, async client => {
      // One more than the limit is asked for, so "some were left out" is said only when some really were.
      const {rows: found} = await client.query('SELECT organization_id AS id, role FROM envsync_members WHERE user_id = $1 ORDER BY organization_id LIMIT $2', [userId, maxOrganizations + 1]);
      const memberships = found.slice(0, maxOrganizations);
      const projects = [];
      for (const {id, role} of memberships) {
        if (projects.length > maxProjects) break;
        await client.query("SELECT set_config('envsync.organization', $1, true)", [id]);
        const {rows} = await client.query(`
          SELECT p.id, p.name, p.organization_id AS "organizationId", p.workspace_id AS "workspaceId"
          FROM envsync_projects p WHERE p.organization_id = $2 AND ($3::boolean
            OR (EXISTS (SELECT 1 FROM envsync_workspace_members w WHERE w.workspace_id = p.workspace_id AND w.user_id = $1)
              AND (NOT p.restricted OR EXISTS (SELECT 1 FROM envsync_project_people q
                WHERE q.project_id = p.id AND q.workspace_id = p.workspace_id AND q.user_id = $1))))
          ORDER BY p.name, p.id LIMIT $4`, [userId, id, role !== 'member', maxProjects + 1]);
        projects.push(...rows);
      }
      return {projects: projects.slice(0, maxProjects), truncated: projects.length > maxProjects || found.length > maxOrganizations};
    }),
  };
}

const hasName = (names, needle) => names.some(name => name.toLowerCase().includes(needle));
const mentions = (report, needle) => [...report.checks, ...report.findings].some(item => item.key?.toLowerCase().includes(needle));

/**
 * Search of variable names across the projects a person can open. Only projects from `visible` are ever read,
 * so nothing about any other project can appear. `name` is part of a name; the answer lists each project with the
 * names that match and their state per environment, newest report first of all, and never a value.
 * @param {{visible: {projects(userId: string): Promise<{projects: {id: string, name: string, organizationId: string, workspaceId: string}[], truncated: boolean}>},
 *   store: {latestScan(project: string): Promise<any>, latestScanMentioning?(project: string, needle: string): Promise<any>, latestInventories(project: string): Promise<any[]>},
 *   stored?: (project: string) => Promise<{slug: string, targets: string[], names: string[]}[]>}} options
 */
export function createFind({visible, store, stored}) {
  return {
    /** @param {string} userId @param {string} name */
    async find(userId, name) {
      const {projects, truncated} = await visible.projects(userId);
      const needle = name.toLowerCase();
      const filter = {state: null, differs: false, attention: false, name: needle};
      const items = [];
      for (let start = 0; start < projects.length; start += together) {
        await Promise.all(projects.slice(start, start + together).map(async project => {
          // The database looks for the name, so only a report that has it is read here at all.
          let scan = store.latestScanMentioning ? await store.latestScanMentioning(project.id, needle) : await store.latestScan(project.id);
          if (scan && !mentions(scan.payload, needle)) scan = null;
          // With a vault, a name it holds counts even when no report mentions it; the names are read, never a value.
          const held = stored ? await stored(project.id) : [];
          const heldMatch = held.some(env => hasName(env.names, needle));
          if (!scan && !heldMatch) return;
          if (!scan) scan = await store.latestScan(project.id);
          const matrix = buildMatrix({report: scan?.payload ?? null, inventories: await store.latestInventories(project.id), stored: held});
          const rows = filterRows(matrix.rows, filter);
          if (!rows.length) return;
          items.push({
            project, scan: scan && {id: scan.id, receivedAt: scan.receivedAt}, environments: matrix.environments,
            matches: rows.slice(0, maxMatches).map(row => ({
              key: row.key, state: row.state, differs: row.differs,
              cells: Object.fromEntries(Object.entries(row.cells).map(([environment, cell]) => [environment, cell?.status ?? null])),
            })),
            moreMatches: Math.max(0, rows.length - maxMatches),
          });
        }));
      }
      items.sort((a, b) => a.project.name.localeCompare(b.project.name) || (a.project.id < b.project.id ? -1 : 1));
      return {items: items.slice(0, maxResults), truncated: truncated || items.length > maxResults};
    },
  };
}

/**
 * `GET /v1/find?q=` for signed-in people: names that contain `q` (1 to 100 letters, digits and underscores, any case)
 * across the projects the person can open. Accounts mode only, like the organizations it searches. Each search counts
 * against the person's own limit, because one reads up to 200 reports.
 * @param {{data: ReturnType<typeof createFind>, sessions: any, origin: string, trustedProxies?: any, limits?: any}} options
 */
export function createFindApi({data, sessions, origin, trustedProxies, limits}) {
  const routes = [{
    method: 'GET', pattern: /^\/v1\/find$/, body: false, spend: 'find',
    async run({userId, query, done, fail}) {
      const name = query.get('q');
      if (name === null || !/^[A-Za-z0-9_]{1,100}$/.test(name)) return fail(400, 'Search for 1 to 100 letters, digits or underscores', 'query');
      done(200, await data.find(userId, name));
    },
  }];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits});
}
