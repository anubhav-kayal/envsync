// Migration 13: access keys. Only the SHA-256 of a key is stored, so the database never holds a usable one.
// Scopes that open these rows:
//   envsync.credential  the digest a request presented: that one key, to check it and note its use
//   envsync.user        a person's own personal keys
//   envsync.organization the service keys of an organization's projects
// Keys are never deleted by the server; a revoked or expired key stays as the record. Deleting a project or a person
// removes their keys through the foreign keys. As with the other tables, this is defence in depth.

const own = "current_setting('envsync.user', true)";
const organization = "current_setting('envsync.organization', true)";
const credential = "current_setting('envsync.credential', true)";

export const tokenSchema = `
CREATE TABLE IF NOT EXISTS envsync_tokens (
  id text PRIMARY KEY,
  digest text NOT NULL UNIQUE,
  hint text NOT NULL,
  name text NOT NULL CHECK (name <> '' AND char_length(name) <= 100),
  kind text NOT NULL CHECK (kind IN ('personal', 'service')),
  user_id text REFERENCES envsync_users(id) ON DELETE CASCADE,
  organization_id text REFERENCES envsync_organizations(id) ON DELETE CASCADE,
  project_id text REFERENCES envsync_projects(id) ON DELETE CASCADE,
  created_by text NOT NULL,
  permissions text[] NOT NULL CHECK (cardinality(permissions) > 0),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'personal' AND user_id IS NOT NULL AND organization_id IS NULL AND project_id IS NULL)
    OR (kind = 'service' AND user_id IS NULL AND organization_id IS NOT NULL AND project_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS envsync_tokens_user ON envsync_tokens(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS envsync_tokens_project ON envsync_tokens(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS envsync_tokens_creator ON envsync_tokens(organization_id, created_by) WHERE organization_id IS NOT NULL;
ALTER TABLE envsync_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS envsync_tokens_read ON envsync_tokens;
DROP POLICY IF EXISTS envsync_tokens_add ON envsync_tokens;
DROP POLICY IF EXISTS envsync_tokens_change ON envsync_tokens;
CREATE POLICY envsync_tokens_read ON envsync_tokens FOR SELECT
  USING (digest = ${credential} OR user_id = ${own} OR organization_id = ${organization});
CREATE POLICY envsync_tokens_add ON envsync_tokens FOR INSERT WITH CHECK (
  (kind = 'personal' AND user_id = ${own}) OR (kind = 'service' AND organization_id = ${organization} AND created_by = ${own}));
CREATE POLICY envsync_tokens_change ON envsync_tokens FOR UPDATE
  USING (digest = ${credential} OR user_id = ${own} OR organization_id = ${organization})
  WITH CHECK (digest = ${credential} OR user_id = ${own} OR organization_id = ${organization});
`;

// For grants, startup checks and isolation checks.
export const tokenTables = [
  {table: 'envsync_tokens', policy: 'envsync_tokens_read', since: 13, privileges: ['SELECT', 'INSERT', 'UPDATE'], custom: true},
];
