import {randomUUID} from 'node:crypto';
import {recordProjectEvent} from './activity.mjs';
import {maxEnvironments, portableName} from '../vault-limits.mjs';

/** A target is a component and an environment of the project's contracts, such as "web/production". */
const targetShape = /^[A-Za-z0-9_.@-]{1,100}\/[A-Za-z0-9_.@-]{1,100}$/;
const slugShape = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const maxTargets = 50;

/** A slug from a name: "Staging EU" becomes "staging-eu". Null when the name has no letter or digit to make one from. */
export const slugFrom = name => {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slugShape.test(slug) ? slug : null;
};

/**
 * Reads the body of a new or changed environment. Returns the fields given, or the code and title of what is wrong.
 * @param {any} input
 * @param {{create: boolean}} options
 */
export function readEnvironmentInput(input, {create}) {
  const out = {};
  if (create || input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 100) return {wrong: 'name', title: 'Use a name of 1 to 100 characters'};
    out.name = name;
  }
  if (create) {
    const slug = input.slug === undefined ? slugFrom(/** @type {string} */ (out.name)) : input.slug;
    if (typeof slug !== 'string' || !slugShape.test(slug)) return {wrong: 'slug', title: 'Use an address of 1 to 40 lower-case letters, digits and hyphens'};
    out.slug = slug;
  }
  if (input.targets !== undefined) {
    const list = input.targets;
    if (!Array.isArray(list) || list.length > maxTargets || new Set(list).size !== list.length || !list.every(item => typeof item === 'string' && targetShape.test(item))) {
      return {wrong: 'targets', title: 'Use up to ' + maxTargets + ' different targets, each as component/environment'};
    }
    out.targets = list;
  }
  if (!create && !Object.keys(out).length) return {wrong: 'body', title: 'Send a name or targets'};
  return out;
}

const columns = `e.slug, e.name, e.position, e.revision, e.updated_at AS "updatedAt", e.updated_by AS "updatedBy",
  coalesce((SELECT array_agg(t.target ORDER BY t.target) FROM envsync_environment_targets t WHERE t.environment_id = e.id), '{}') AS targets,
  (SELECT count(*)::int FROM envsync_values v WHERE v.environment_id = e.id) AS keys`;

/** The result of a change that needs something not there or already taken: `{problem}` with a name the route turns into an answer. */
const refused = problem => ({problem});

/**
 * The live key list of an environment as an inventory snapshot, the shape doctor, guard and drift read. Only portable
 * names are listed: a name with a dot or hyphen is stored but no contract, scan or inventory can name it, so it is left out.
 * The snapshot is complete, because the vault holds every name the environment has, and carries no value.
 * @param {string} scope
 * @param {string[]} names
 * @param {number} [now]
 */
export const inventoryOf = (scope, names, now = Date.now()) => ({
  scope, observedAt: new Date(now).toISOString(), complete: true, keys: names.filter(portableName).sort(),
});

/**
 * Environments of a project, in PostgreSQL. Who may do what was decided by the caller. Every call runs in one
 * transaction with the project scope set; a change is recorded in activity in that same transaction.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresEnvironments(store) {
  const inProject = (project, work) => store.within({'envsync.project': project}, work);
  const find = async (client, project, slug) => (await client.query(`SELECT ${columns} FROM envsync_environments e WHERE e.project = $1 AND e.slug = $2`, [project, slug])).rows[0];
  /** Claims targets for an environment; false when one belongs to another. */
  const claim = async (client, project, id, targets) => {
    await client.query('DELETE FROM envsync_environment_targets WHERE environment_id = $1', [id]);
    for (const target of targets) {
      const {rowCount} = await client.query('INSERT INTO envsync_environment_targets(project, target, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [project, target, id]);
      if (!rowCount) return false;
    }
    return true;
  };
  const subject = item => ({kind: 'environment', id: item.slug, label: item.name});
  return {
    list: project => inProject(project, async client => (await client.query(`SELECT ${columns} FROM envsync_environments e WHERE e.project = $1 ORDER BY e.position, e.slug`, [project])).rows),

    get: (project, slug) => inProject(project, client => find(client, project, slug)),

    /**
     * What each environment holds, for the matrix and Find: its address, its targets and its portable names (no value is read).
     * @param {string} project
     */
    stored: project => inProject(project, async client => (await client.query(`
      SELECT e.slug, coalesce((SELECT array_agg(t.target ORDER BY t.target) FROM envsync_environment_targets t WHERE t.environment_id = e.id), '{}') AS targets,
        coalesce((SELECT array_agg(v.key ORDER BY v.key) FROM envsync_values v WHERE v.environment_id = e.id AND v.key ~ '^[A-Za-z_][A-Za-z0-9_]*$'), '{}') AS names
      FROM envsync_environments e WHERE e.project = $1 ORDER BY e.position, e.slug`, [project])).rows),

    /** The live key list of an environment as an inventory snapshot (see `inventoryOf`), or `{problem: 'missing'}`. Reads names only. */
    inventory: (project, slug, scope = slug, now = Date.now()) => inProject(project, async client => {
      const {rows: [env]} = await client.query('SELECT id FROM envsync_environments WHERE project = $1 AND slug = $2', [project, slug]);
      if (!env) return refused('missing');
      const {rows} = await client.query('SELECT key FROM envsync_values WHERE environment_id = $1', [env.id]);
      return {snapshot: inventoryOf(scope, rows.map(row => row.key), now)};
    }),

    /** Makes an environment. Environments of one project are counted under one lock, so parallel requests cannot pass the limit. */
    create: (project, {name, slug, targets = []}, actor, address = null) => inProject(project, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('envsync-environments:' || $1, 0))", [project]);
      const {rows: [count]} = await client.query('SELECT count(*)::int AS n, coalesce(max(position), -1) + 1 AS next FROM envsync_environments WHERE project = $1', [project]);
      if (count.n >= maxEnvironments) return refused('limit');
      const id = randomUUID();
      const made = await client.query('INSERT INTO envsync_environments(id, project, slug, name, position, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (project, slug) DO NOTHING',
        [id, project, slug, name, count.next, actor.id]);
      if (!made.rowCount) return refused('slug');
      if (!await claim(client, project, id, targets)) {
        // The rollback below undoes the environment; the answer says which target was the trouble.
        throw Object.assign(new Error('target'), {refusal: 'target'});
      }
      const item = await find(client, project, slug);
      await recordProjectEvent(client, project, {actor, action: 'environment.created', subject: subject(item), detail: {targets}, address});
      return {item};
    }).catch(error => {
      if (error?.refusal) return refused(error.refusal);
      throw error;
    }),

    /** Renames an environment or changes its targets. The values stay as they are. */
    update: (project, slug, changes, actor, address = null) => inProject(project, async client => {
      const {rows: [row]} = await client.query('SELECT id FROM envsync_environments WHERE project = $1 AND slug = $2 FOR UPDATE', [project, slug]);
      if (!row) return refused('missing');
      if (changes.name !== undefined) {
        await client.query('UPDATE envsync_environments SET name = $2, updated_by = $3, updated_at = now() WHERE id = $1', [row.id, changes.name, actor.id]);
      }
      if (changes.targets !== undefined && !await claim(client, project, row.id, changes.targets)) throw Object.assign(new Error('target'), {refusal: 'target'});
      const item = await find(client, project, slug);
      await recordProjectEvent(client, project, {actor, action: 'environment.updated', subject: subject(item),
        detail: {...(changes.name === undefined ? {} : {renamed: true}), ...(changes.targets === undefined ? {} : {targets: changes.targets})}, address});
      return {item};
    }).catch(error => {
      if (error?.refusal) return refused(error.refusal);
      throw error;
    }),

    /** Deletes an environment with its values. */
    remove: (project, slug, actor, address = null) => inProject(project, async client => {
      const {rows: [row]} = await client.query('DELETE FROM envsync_environments WHERE project = $1 AND slug = $2 RETURNING name', [project, slug]);
      if (!row) return refused('missing');
      await recordProjectEvent(client, project, {actor, action: 'environment.deleted', subject: {kind: 'environment', id: slug, label: row.name}, address});
      return {ok: true};
    }),
  };
}
