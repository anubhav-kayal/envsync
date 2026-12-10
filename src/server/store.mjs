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
`;

export function postgresStore(pool) {
  return {
    async insert(project, id, report) {
      const {rows} = await pool.query(`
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
        )
        SELECT id, received_at AS "receivedAt" FROM saved
      `, [project, id, report]);
      return rows[0] ?? null;
    },
    async list(project) {
      const {rows} = await pool.query(`
        SELECT id, received_at AS "receivedAt", payload->>'revision' AS revision
        FROM envsync_scans WHERE project = $1
        ORDER BY received_at DESC, id DESC LIMIT 50
      `, [project]);
      return rows;
    },
    async get(project, id) {
      const {rows} = await pool.query(`
        SELECT payload FROM envsync_scans WHERE project = $1 AND id = $2
      `, [project, id]);
      return rows[0]?.payload ?? null;
    },
    async audit(project) {
      const {rows} = await pool.query(`
        SELECT scan_id AS "scanId", occurred_at AS "occurredAt", action
        FROM envsync_audit_events WHERE project = $1
        ORDER BY occurred_at DESC, scan_id DESC LIMIT 50
      `, [project]);
      return rows;
    },
    async prune() {
      await pool.query(`DELETE FROM envsync_scans WHERE received_at < now() - interval '30 days'`);
    },
  };
}
