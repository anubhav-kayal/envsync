import {advance, retryAfter, rules} from './limits.mjs';
import {directoryTables} from './directory-schema.mjs';
import {factorTables} from './factors-schema.mjs';
import {tokenTables} from './tokens-schema.mjs';
import {handoffTables} from './handoffs-schema.mjs';
import {tombstoneTables} from './tombstones-schema.mjs';
import {vaultTables} from './vault-schema.mjs';
import {accountTables, challengeExpired, sessionExpired} from './people-schema.mjs';

export const schema = `
CREATE TABLE IF NOT EXISTS envsync_scans (
  project text NOT NULL,
  id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  PRIMARY KEY(project, id)
);
CREATE INDEX IF NOT EXISTS envsync_scans_recent
  ON envsync_scans(project, received_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS envsync_audit_events (
  project text NOT NULL,
  scan_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL CHECK (action IN ('scan.published')),
  PRIMARY KEY (project, scan_id, action),
  FOREIGN KEY (project, scan_id) REFERENCES envsync_scans(project, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS envsync_audit_recent
  ON envsync_audit_events(project, occurred_at DESC, scan_id DESC);
CREATE TABLE IF NOT EXISTS envsync_deployments (
  project text NOT NULL,
  id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  PRIMARY KEY(project, id)
);
CREATE INDEX IF NOT EXISTS envsync_deployments_timeline
  ON envsync_deployments(project, (payload->>'occurredAt') DESC, id DESC);
CREATE TABLE IF NOT EXISTS envsync_inventory (
  project text NOT NULL,
  id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  PRIMARY KEY(project, id)
);
CREATE INDEX IF NOT EXISTS envsync_inventory_recent
  ON envsync_inventory(project, received_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS envsync_policies (
  project text PRIMARY KEY,
  version integer NOT NULL CHECK (version > 0),
  policy jsonb NOT NULL
);
`;

// Migration 2: counters for failed credentials. Not tied to a project, so no row policy;
// buckets are hashes and hold no credential or address.
export const limitsSchema = `
CREATE TABLE IF NOT EXISTS envsync_limits (
  bucket text PRIMARY KEY,
  window_started timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  blocked_until timestamptz
);
`;

// Migration 3: the activity log and the owner-written settings. The runtime role may read settings
// and add or read activity, never update either. Rows older than the retention period can be deleted
// only while the maintenance scope is set, and the cutoff lives in these policies, not in server code.
const retention = "make_interval(days => (SELECT value::int FROM envsync_settings WHERE key = 'activity_retention_days'))";
const maintenance = "current_setting('envsync.maintenance', true) = 'on'";
export const activitySchema = `
CREATE TABLE IF NOT EXISTS envsync_settings (
  key text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO envsync_settings(key, value) VALUES ('activity_retention_days', '365') ON CONFLICT (key) DO NOTHING;
CREATE TABLE IF NOT EXISTS envsync_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  organization_id text,
  project text,
  user_id text,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  actor_label text NOT NULL,
  action text NOT NULL,
  subject_kind text NOT NULL,
  subject_id text NOT NULL,
  subject_label text,
  detail jsonb NOT NULL DEFAULT '{}',
  address text
);
CREATE INDEX IF NOT EXISTS envsync_activity_project ON envsync_activity(project, id DESC);
CREATE INDEX IF NOT EXISTS envsync_activity_time ON envsync_activity(occurred_at);
CREATE UNIQUE INDEX IF NOT EXISTS envsync_activity_published
  ON envsync_activity(project, action, subject_kind, subject_id)
  WHERE action IN ('scan.published', 'inventory.published', 'deployment.published');
ALTER TABLE envsync_activity ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS envsync_activity_read ON envsync_activity;
DROP POLICY IF EXISTS envsync_activity_add ON envsync_activity;
DROP POLICY IF EXISTS envsync_activity_expire ON envsync_activity;
CREATE POLICY envsync_activity_read ON envsync_activity FOR SELECT USING (
  project = current_setting('envsync.project', true)
  OR (${maintenance} AND occurred_at < now() - ${retention})
);
CREATE POLICY envsync_activity_add ON envsync_activity FOR INSERT WITH CHECK (
  project = current_setting('envsync.project', true)
);
CREATE POLICY envsync_activity_expire ON envsync_activity FOR DELETE USING (
  ${maintenance} AND occurred_at < now() - ${retention}
);
`;

// Migration 4: the hourly cleanup. Reports are kept 30 days and inventories and deployments 90.
// While the maintenance scope is set, rows past those cutoffs become readable and deletable in every
// project, and nothing else does. The cutoffs are in the policies, so a server that asks to clean up
// cannot remove anything newer. Each table's project policy is unchanged.
export const expiry = {
  envsync_scans: "interval '30 days'",
  envsync_inventory: "interval '90 days'",
  envsync_deployments: "interval '90 days'",
};
export const cleanupSchema = Object.entries(expiry).map(([table, age]) => `
DROP POLICY IF EXISTS ${table}_expired_read ON ${table};
DROP POLICY IF EXISTS ${table}_expired_delete ON ${table};
CREATE POLICY ${table}_expired_read ON ${table} FOR SELECT USING (
  ${maintenance} AND received_at < now() - ${age}
);
CREATE POLICY ${table}_expired_delete ON ${table} FOR DELETE USING (
  ${maintenance} AND received_at < now() - ${age}
);
`).join('');

// Migration 5: indexes for batched deletion of expired rows and stale limit buckets.
export const indexSchema = `
CREATE INDEX IF NOT EXISTS envsync_scans_received ON envsync_scans(received_at);
CREATE INDEX IF NOT EXISTS envsync_inventory_received ON envsync_inventory(received_at);
CREATE INDEX IF NOT EXISTS envsync_deployments_received ON envsync_deployments(received_at);
CREATE INDEX IF NOT EXISTS envsync_limits_window ON envsync_limits(window_started);
`;

// Tables that are not scoped by project, with the privileges the server needs on them.
export const unscopedTables = [
  {table: 'envsync_limits', since: 2, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE']},
  {table: 'envsync_settings', since: 3, privileges: ['SELECT']},
];

// Every table scoped by envsync.project, with the migration that enabled its policy.
// Add new project-scoped tables here so isolation checks cover them.
export const isolatedTables = [
  {table: 'envsync_scans', policy: 'envsync_scans_project', since: 1, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE']},
  {table: 'envsync_audit_events', policy: 'envsync_audit_project', since: 1, privileges: ['SELECT', 'INSERT']},
  {table: 'envsync_deployments', policy: 'envsync_deployments_project', since: 1, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE']},
  {table: 'envsync_inventory', policy: 'envsync_inventory_project', since: 1, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE']},
  {table: 'envsync_policies', policy: 'envsync_policies_project', since: 1, privileges: ['SELECT', 'INSERT', 'UPDATE']},
  // Own policies (see activitySchema), so isolationSql does not generate one.
  {table: 'envsync_activity', policy: 'envsync_activity_read', since: 3, privileges: ['SELECT', 'INSERT', 'DELETE'], custom: true},
];

export function isolationSql(version) {
  return isolatedTables.filter(entry => entry.since === version && !entry.custom).map(({table, policy}) => `
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ${policy} ON ${table};
CREATE POLICY ${policy} ON ${table} USING (
  project = current_setting('envsync.project', true)
) WITH CHECK (
  project = current_setting('envsync.project', true)
);
`).join('');
}

export const isolation = isolationSql(1);

/** Checks that the role cannot bypass row policies. `accounts` adds the people and session tables to the check, and `vault` the tables of stored values. */
export async function verifyRestrictedRole(pool, {accounts = false, vault = false} = {}) {
  const names = [...isolatedTables, ...(accounts ? [...accountTables, ...directoryTables, ...tokenTables, ...factorTables, ...handoffTables, ...tombstoneTables, ...(vault ? vaultTables : [])] : [])].map(entry => entry.table);
  const result = await pool.query(`
    SELECT current_user AS role,
      bool_and(c.relrowsecurity AND NOT pg_has_role(c.relowner, 'USAGE')) AS isolated
    FROM pg_class c
    WHERE c.oid = ANY ($1::text[]::regclass[])
    HAVING count(*) = $2
  `, [names, names.length]);
  const [{role, isolated} = {}] = result.rows;
  const {rows: [privileges]} = await pool.query(
    'SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = $1', [role],
  );
  if (!isolated || privileges?.bypass !== false) throw new Error('Database runtime role bypasses row isolation.');
}

export function postgresStore(pool) {
  // One transaction on one connection: BEGIN, `setup`, `work`, COMMIT; ROLLBACK on any error.
  async function transaction(setup, work) {
    const client = await pool.connect();
    let broken;
    try {
      await client.query('BEGIN');
      await setup(client);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (cleanupError) {
        broken = cleanupError;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }
  const scoped = (project, statement, args) => transaction(
    client => client.query("SELECT set_config('envsync.project', $1, true)", [project]),
    client => client.query(statement, args),
  );
  const settingName = /^envsync\.[a-z_]+$/;
  /**
   * For longer work than one statement: runs `work` in a transaction with each
   * setting applied transaction-locally so row policies see it.
   * @template T
   * @param {Record<string, string>} settings
   * @param {(client: import('pg').PoolClient) => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function within(settings, work) {
    const entries = Object.entries(settings);
    for (const [name] of entries) if (!settingName.test(name)) throw new Error('Invalid database setting.');
    return transaction(async client => {
      for (const [name, value] of entries) await client.query('SELECT set_config($1, $2, true)', [name, value]);
    }, work);
  }
  // A statement fragment that records `event` (parameter number `at`, JSON or NULL) for each row of `from`.
  // It is part of the statement that changes the data, so both commit together or neither does.
  const logged = (from, at) => `INSERT INTO envsync_activity(project, actor_kind, actor_id, actor_label, action,
      subject_kind, subject_id, subject_label, detail, address)
    SELECT ${from}.project, e->'actor'->>'kind', e->'actor'->>'id', e->'actor'->>'label', e->>'action',
      e->'subject'->>'kind', e->'subject'->>'id', e->'subject'->>'label', coalesce(e->'detail', '{}'::jsonb), e->>'address'
    FROM ${from}, (SELECT $${at}::jsonb AS e) AS event WHERE e IS NOT NULL
    ON CONFLICT DO NOTHING`;
  const epoch = column => `(extract(epoch from ${column}) * 1000)::float8`;
  const limits = {
    async check(key) {
      const {rows} = await pool.query(
        `SELECT ceil(extract(epoch from blocked_until - now()))::int AS retry
         FROM envsync_limits WHERE bucket = $1 AND blocked_until > now()`, [key]);
      return rows[0]?.retry ?? 0;
    },
    // One row lock covers the read and the write, so parallel failures are all counted.
    fail: (key, rule) => transaction(() => {}, async client => {
      await client.query('INSERT INTO envsync_limits(bucket, attempts) VALUES ($1, 0) ON CONFLICT (bucket) DO NOTHING', [key]);
      const {rows: [found]} = await client.query(`
        SELECT attempts, ${epoch('window_started')} AS "windowStarted", ${epoch('blocked_until')} AS "blockedUntil",
          ${epoch('now()')} AS now FROM envsync_limits WHERE bucket = $1 FOR UPDATE`, [key]);
      const row = advance(found, found.now, rule);
      await client.query(`
        UPDATE envsync_limits SET attempts = $2, window_started = to_timestamp($3::float8 / 1000),
          blocked_until = to_timestamp($4::float8 / 1000) WHERE bucket = $1`,
      [key, row.attempts, row.windowStarted, row.blockedUntil]);
      return retryAfter(row, found.now);
    }),
    async clear(key) {
      await pool.query('DELETE FROM envsync_limits WHERE bucket = $1', [key]);
    },
    // Gives back one counted attempt, unless the bucket has already blocked.
    async forgive(key) {
      await pool.query('UPDATE envsync_limits SET attempts = attempts - 1 WHERE bucket = $1 AND attempts > 0 AND (blocked_until IS NULL OR blocked_until <= now())', [key]);
    },
    // A row is stale once its window and any block it could have started are over.
    // Deleted in bounded batches, so a large backlog never hits the statement timeout as one statement.
    async prune(batch = 1000, maxBatches = 1000) {
      const lifetime = Math.max(...Object.values(rules).map(rule => rule.window + rule.block));
      let removed = 0;
      for (let round = 0; round < maxBatches; round++) {
        const {rowCount} = await pool.query(`DELETE FROM envsync_limits WHERE bucket IN (
          SELECT bucket FROM envsync_limits
          WHERE window_started < now() - make_interval(secs => $1) AND (blocked_until IS NULL OR blocked_until < now())
          LIMIT $2)`, [lifetime, batch]);
        removed += rowCount ?? 0;
        if ((rowCount ?? 0) < batch) break;
      }
      return removed;
    },
  };
  return {
    within,
    limits,
    async ready() {
      await pool.query('SELECT 1');
    },
    async insert(project, id, report, event = null) {
      const {rows} = await scoped(project, `
        WITH saved AS (
          INSERT INTO envsync_scans(project, id, payload)
          VALUES ($1, $2, $3)
          ON CONFLICT (project, id) DO UPDATE SET payload = envsync_scans.payload
          WHERE envsync_scans.payload = EXCLUDED.payload
          RETURNING project, id, received_at
        ), recorded AS (
          INSERT INTO envsync_audit_events(project, scan_id, action)
          SELECT project, id, 'scan.published' FROM saved
          ON CONFLICT (project, scan_id, action) DO NOTHING
        ), noted AS (${logged('saved', 4)})
        SELECT id, received_at AS "receivedAt" FROM saved
      `, [project, id, report, event]);
      return rows[0] ?? null;
    },
    async list(project) {
      const {rows} = await scoped(project, `
        SELECT id, received_at AS "receivedAt", payload->>'revision' AS revision
        FROM envsync_scans WHERE project = $1
        ORDER BY received_at DESC, id DESC LIMIT 50
      `, [project]);
      return rows;
    },
    async get(project, id) {
      const {rows} = await scoped(project, `
        SELECT payload FROM envsync_scans WHERE project = $1 AND id = $2
      `, [project, id]);
      return rows[0]?.payload ?? null;
    },
    async audit(project) {
      const {rows} = await scoped(project, `
        SELECT scan_id AS "scanId", occurred_at AS "occurredAt", action
        FROM envsync_audit_events WHERE project = $1
        ORDER BY occurred_at DESC, scan_id DESC LIMIT 50
      `, [project]);
      return rows;
    },
    /**
     * Newest first, one page. `next` is the cursor for the following page, or null at the end.
     * @param {string} project
     * @param {{limit: number, before: string | null, action: string | null, actorKind: string | null, since: string | null, until: string | null}} filter
     */
    async activity(project, {limit, before, action, actorKind, since, until}) {
      const {rows} = await scoped(project, `
        SELECT id, occurred_at AS "occurredAt",
          actor_kind AS "actorKind", actor_id AS "actorId", actor_label AS "actorLabel", action,
          subject_kind AS "subjectKind", subject_id AS "subjectId", subject_label AS "subjectLabel", detail, address
        FROM envsync_activity
        WHERE project = $1 AND ($2::bigint IS NULL OR id < $2) AND ($3::text IS NULL OR action = $3)
          AND ($4::text IS NULL OR actor_kind = $4) AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::timestamptz IS NULL OR occurred_at <= $6)
        ORDER BY id DESC LIMIT $7
      `, [project, before, action, actorKind, since, until, limit + 1]);
      const page = rows.slice(0, limit);
      return {items: page, next: rows.length > limit ? String(page[page.length - 1].id) : null};
    },
    async insertDeployment(project, id, report, event = null) {
      const {rows} = await scoped(project, `
        WITH saved AS (
          INSERT INTO envsync_deployments(project, id, payload) VALUES ($1, $2, $3)
          ON CONFLICT (project, id) DO UPDATE SET payload = envsync_deployments.payload
          WHERE envsync_deployments.payload = EXCLUDED.payload
          RETURNING project, id, received_at
        ), noted AS (${logged('saved', 4)})
        SELECT id, received_at AS "receivedAt" FROM saved
      `, [project, id, report, event]);
      return rows[0] ?? null;
    },
    async listDeployments(project) {
      const {rows} = await scoped(project, `
        SELECT id, payload FROM envsync_deployments WHERE project = $1
        ORDER BY (payload->>'occurredAt') DESC, id DESC LIMIT 100
      `, [project]);
      return rows.map(row => ({id: row.id, ...row.payload}));
    },
    async insertInventory(project, id, snapshot, event = null) {
      const {rows} = await scoped(project, `
        WITH saved AS (
          INSERT INTO envsync_inventory(project, id, payload) VALUES ($1, $2, $3)
          ON CONFLICT (project, id) DO UPDATE SET payload = envsync_inventory.payload
          WHERE envsync_inventory.payload = EXCLUDED.payload
          RETURNING project, id, received_at
        ), noted AS (${logged('saved', 4)})
        SELECT id, received_at AS "receivedAt" FROM saved
      `, [project, id, snapshot, event]);
      return rows[0] ?? null;
    },
    async listInventories(project) {
      const {rows} = await scoped(project, `
        SELECT id, received_at AS "receivedAt", payload->>'scope' AS scope,
          payload->>'observedAt' AS "observedAt", payload->'complete' AS complete
        FROM envsync_inventory WHERE project = $1
        ORDER BY received_at DESC, id DESC LIMIT 50
      `, [project]);
      return rows;
    },
    async getInventory(project, id) {
      const {rows} = await scoped(project,
        'SELECT payload FROM envsync_inventory WHERE project = $1 AND id = $2', [project, id]);
      return rows[0]?.payload ?? null;
    },
    /** The newest report of the project, or null. */
    async latestScan(project) {
      const {rows} = await scoped(project, `
        SELECT id, received_at AS "receivedAt", payload FROM envsync_scans WHERE project = $1
        ORDER BY received_at DESC, id DESC LIMIT 1
      `, [project]);
      return rows[0] ?? null;
    },
    /** One report of the project by id, in the shape latestScan answers, or null. */
    async scanById(project, id) {
      const {rows} = await scoped(project, `
        SELECT id, received_at AS "receivedAt", payload FROM envsync_scans WHERE project = $1 AND id = $2
      `, [project, id]);
      return rows[0] ?? null;
    },
    /**
     * The newest report of the project when one of its checks or findings has a name containing `needle` (already lower case),
     * otherwise null. The name is looked for in the database, so a report that does not mention it is never sent here to be read.
     */
    async latestScanMentioning(project, needle) {
      const {rows} = await scoped(project, `
        SELECT id, received_at AS "receivedAt", payload FROM (
          SELECT id, received_at, payload FROM envsync_scans WHERE project = $1 ORDER BY received_at DESC, id DESC LIMIT 1
        ) latest
        WHERE EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(latest.payload->'checks') = 'array' THEN latest.payload->'checks' ELSE '[]'::jsonb END
            || CASE WHEN jsonb_typeof(latest.payload->'findings') = 'array' THEN latest.payload->'findings' ELSE '[]'::jsonb END
          ) item WHERE jsonb_typeof(item) = 'object' AND strpos(lower(item->>'key'), $2) > 0
        )
      `, [project, needle]);
      return rows[0] ?? null;
    },
    /** The newest snapshot of each scope (by the time it was observed), at most 100 scopes, the first by name. */
    async latestInventories(project) {
      const {rows} = await scoped(project, `
        SELECT payload FROM (
          SELECT DISTINCT ON (payload->>'scope') payload FROM envsync_inventory WHERE project = $1
          ORDER BY payload->>'scope', payload->>'observedAt' DESC, received_at DESC, id DESC
        ) newest ORDER BY payload->>'scope' LIMIT 100
      `, [project]);
      return rows.map(row => row.payload);
    },
    async getPolicy(project) {
      const {rows} = await scoped(project, 'SELECT version, policy FROM envsync_policies WHERE project = $1', [project]);
      return rows[0] ?? null;
    },
    async updatePolicy(project, expectedVersion, policy, event = null) {
      const query = expectedVersion === 0
        ? `INSERT INTO envsync_policies(project, version, policy)
           SELECT $1, 1, $3::jsonb WHERE $2::integer = 0
           ON CONFLICT (project) DO NOTHING RETURNING project, version, policy`
        : `UPDATE envsync_policies SET version = version + 1, policy = $3
           WHERE project = $1 AND version = $2 RETURNING project, version, policy`;
      // The activity row is part of the same statement, so the edit and its record commit together.
      const {rows} = await scoped(project, `WITH changed AS (${query}), noted AS (${logged('changed', 4)})
        SELECT version, policy FROM changed`, [project, expectedVersion, policy, event]);
      return rows[0] ?? null;
    },
    /**
     * Deletes expired reports, inventories, deployments and activity in every project, including
     * projects created in the dashboard that no file lists. Rows go in small batches, each in its own
     * transaction, so a backlog never meets the statement timeout as one statement. A table that fails
     * does not stop the others; the error is thrown at the end with `removed` attached.
     * With `accounts`, expired sign-in sessions and one-time challenges are removed too.
     * Returns the number of rows removed per table.
     */
    async cleanup({batch = 1000, maxBatches = 1000, accounts = false} = {}) {
      const removed = {};
      let failure;
      /** @type {Record<string, string>} */
      const ages = {
        ...Object.fromEntries(Object.entries(expiry).map(([table, age]) => [table, `received_at < now() - ${age}`])),
        envsync_activity: `occurred_at < now() - ${retention}`,
        ...(accounts ? {envsync_sessions: sessionExpired, envsync_challenges: challengeExpired} : {}),
      };
      for (const [table, age] of Object.entries(ages)) {
        removed[table] = 0;
        try {
          for (let round = 0; round < maxBatches; round++) {
            const result = await within({'envsync.maintenance': 'on'}, client => client.query(
              `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE ${age} LIMIT $1))`, [batch]));
            removed[table] += result.rowCount ?? 0;
            if ((result.rowCount ?? 0) < batch) break;
          }
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw Object.assign(failure instanceof Error ? failure : new Error('Cleanup failed.'), {removed});
      return removed;
    },
  };
}
