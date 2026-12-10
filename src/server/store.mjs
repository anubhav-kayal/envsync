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
`;

export function postgresStore(pool) {
  return {
    async insert(project, id, report) {
      const {rows} = await pool.query(`
        INSERT INTO envsync_scans(project, id, payload)
        VALUES ($1, $2, $3)
        ON CONFLICT (project, id) DO UPDATE SET payload = envsync_scans.payload
        WHERE envsync_scans.payload = EXCLUDED.payload
        RETURNING id, received_at AS "receivedAt"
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
    async prune() {
      await pool.query(`DELETE FROM envsync_scans WHERE received_at < now() - interval '30 days'`);
    },
  };
}
