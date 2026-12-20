// Migration 8: organizations, people in them, workspaces and projects, used only in accounts mode.
// Scopes (transaction-local settings) that open these rows:
//   envsync.organization  one organization id: everything of that organization
//   envsync.user          a person: their own membership rows
//   envsync.project       one project id: that project's row
//   envsync.seed          'on' while the projects file is copied into the database at startup
// As with the other tables, this is defence in depth: a compromised server can set its own scope.

const own = "current_setting('envsync.user', true)";
const organization = "current_setting('envsync.organization', true)";
const project = "current_setting('envsync.project', true)";
const seed = "current_setting('envsync.seed', true) = 'on'";
const credential = "current_setting('envsync.credential', true)";

const policies = (table, list) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;\n` + list.map(([name, command, using, check]) => `
DROP POLICY IF EXISTS ${table}_${name} ON ${table};
CREATE POLICY ${table}_${name} ON ${table} FOR ${command}${using ? ' USING (' + using + ')' : ''}${check ? ' WITH CHECK (' + check + ')' : ''};`).join('') + '\n';

/** The four policies of a table whose rows say which organization they belong to, plus extra ways to read. */
const byOrganization = (table, column, extraRead = []) => policies(table, [
  ['read', 'SELECT', [`${column} = ${organization}`, seed, ...extraRead].join(' OR ')],
  ['add', 'INSERT', null, `${column} = ${organization} OR ${seed}`],
  ['change', 'UPDATE', `${column} = ${organization}`, `${column} = ${organization}`],
  ['remove', 'DELETE', `${column} = ${organization}`],
]);

export const directorySchema = `
CREATE TABLE IF NOT EXISTS envsync_organizations (
  id text PRIMARY KEY,
  address text NOT NULL UNIQUE CHECK (address ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  name text NOT NULL CHECK (name <> '' AND char_length(name) <= 100),
  require_second_factor boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS envsync_members (
  organization_id text NOT NULL REFERENCES envsync_organizations(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES envsync_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'administrator', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
-- An organization has at most one owner, whatever races to claim or transfer it.
CREATE UNIQUE INDEX IF NOT EXISTS envsync_members_one_owner ON envsync_members(organization_id) WHERE role = 'owner';
CREATE INDEX IF NOT EXISTS envsync_members_user ON envsync_members(user_id);
CREATE TABLE IF NOT EXISTS envsync_workspaces (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES envsync_organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name <> '' AND char_length(name) <= 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name),
  UNIQUE (id, organization_id)
);
CREATE TABLE IF NOT EXISTS envsync_workspace_members (
  workspace_id text NOT NULL,
  organization_id text NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('maintainer', 'consumer', 'viewer')),
  PRIMARY KEY (workspace_id, user_id),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES envsync_workspaces(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, user_id) REFERENCES envsync_members(organization_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS envsync_workspace_members_user ON envsync_workspace_members(user_id);
-- The id is the one used in URLs and in the projects file, so it keeps their pattern.
CREATE TABLE IF NOT EXISTS envsync_projects (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_.-]{1,100}$'),
  organization_id text NOT NULL,
  workspace_id text NOT NULL,
  name text NOT NULL CHECK (name <> '' AND char_length(name) <= 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  restricted boolean NOT NULL DEFAULT false,
  accept_file_credentials boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES envsync_workspaces(id, organization_id)
);
CREATE INDEX IF NOT EXISTS envsync_projects_organization ON envsync_projects(organization_id);
-- Who may open a restricted project: workspace members it names.
CREATE TABLE IF NOT EXISTS envsync_project_people (
  project_id text NOT NULL REFERENCES envsync_projects(id) ON DELETE CASCADE,
  workspace_id text NOT NULL,
  organization_id text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (project_id, workspace_id, user_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES envsync_workspace_members(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS envsync_project_people_user ON envsync_project_people(user_id);
-- A project copied from the projects file is recorded once, and stays recorded after it is deleted or moved,
-- so starting the server again never brings it back or puts it back. No foreign key, for that reason.
CREATE TABLE IF NOT EXISTS envsync_seeded_projects (
  file_project_id text PRIMARY KEY,
  seeded_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
` + byOrganization('envsync_organizations', 'id', [`id IN (SELECT organization_id FROM envsync_members WHERE user_id = ${own})`])
  + byOrganization('envsync_members', 'organization_id', [`user_id = ${own}`])
  + byOrganization('envsync_workspaces', 'organization_id')
  + byOrganization('envsync_workspace_members', 'organization_id', [`user_id = ${own}`])
  + byOrganization('envsync_projects', 'organization_id', [`id = ${project}`])
  + byOrganization('envsync_project_people', 'organization_id', [`user_id = ${own}`])
  + policies('envsync_seeded_projects', [
    ['read', 'SELECT', `${seed} OR file_project_id = ${project}`],
    ['add', 'INSERT', null, seed],
    ['change', 'UPDATE', `${seed} OR file_project_id = ${project}`, `${seed} OR file_project_id = ${project}`],
  ]);

const all = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
// Tables of the directory, for grants, startup checks and isolation checks.
export const directoryTables = [
  {table: 'envsync_organizations', policy: 'envsync_organizations_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_members', policy: 'envsync_members_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_workspaces', policy: 'envsync_workspaces_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_workspace_members', policy: 'envsync_workspace_members_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_projects', policy: 'envsync_projects_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_project_people', policy: 'envsync_project_people_read', since: 8, privileges: all, custom: true},
  {table: 'envsync_seeded_projects', policy: 'envsync_seeded_projects_read', since: 8, privileges: ['SELECT', 'INSERT', 'UPDATE'], custom: true},
  {table: 'envsync_invitations', policy: 'envsync_invitations_read', since: 11, privileges: ['SELECT', 'INSERT', 'UPDATE'], custom: true},
  {table: 'envsync_seeded_organizations', policy: 'envsync_seeded_organizations_read', since: 12, privileges: ['SELECT', 'INSERT'], custom: true},
];

// Migration 9: what organization work needs beyond the tables themselves.
//   people of an organization can read each other's names (organization scope opens them)
//   the activity log accepts and shows events of an organization, which have no project
//   envsync.claim lets a setup code look up an organization by its address, and only while it is spent
const orgScope = "organization_id = current_setting('envsync.organization', true)";
export const organizationAccessSchema = `
DROP POLICY IF EXISTS envsync_users_read ON envsync_users;
CREATE POLICY envsync_users_read ON envsync_users FOR SELECT USING (
  id = current_setting('envsync.user', true) OR sign_in_email = current_setting('envsync.login', true)
  OR email = current_setting('envsync.login', true)
  OR id IN (SELECT user_id FROM envsync_members WHERE ${orgScope})
);
DROP POLICY IF EXISTS envsync_activity_read ON envsync_activity;
DROP POLICY IF EXISTS envsync_activity_add ON envsync_activity;
CREATE POLICY envsync_activity_read ON envsync_activity FOR SELECT USING (
  project = current_setting('envsync.project', true) OR ${orgScope}
  OR (current_setting('envsync.maintenance', true) = 'on'
    AND occurred_at < now() - make_interval(days => (SELECT value::int FROM envsync_settings WHERE key = 'activity_retention_days')))
);
CREATE POLICY envsync_activity_add ON envsync_activity FOR INSERT WITH CHECK (
  project = current_setting('envsync.project', true) OR ${orgScope}
);
DROP POLICY IF EXISTS envsync_organizations_read ON envsync_organizations;
CREATE POLICY envsync_organizations_read ON envsync_organizations FOR SELECT USING (
  id = current_setting('envsync.organization', true) OR current_setting('envsync.seed', true) = 'on'
  OR current_setting('envsync.claim', true) = 'on'
  OR id IN (SELECT organization_id FROM envsync_members WHERE user_id = current_setting('envsync.user', true))
);
`;

// Migration 10: a workspace can be read by its id alone, so a route naming only a workspace can find the
// organization it belongs to before deciding what the caller may see. The caller's membership is checked next.
export const workspaceLookupSchema = `
DROP POLICY IF EXISTS envsync_workspaces_read ON envsync_workspaces;
CREATE POLICY envsync_workspaces_read ON envsync_workspaces FOR SELECT USING (
  organization_id = current_setting('envsync.organization', true) OR current_setting('envsync.seed', true) = 'on'
  OR id = current_setting('envsync.workspace', true)
);
`;

// Migration 11: invitations. Only the SHA-256 of a code is stored, so the database never holds a usable one.
// The organization's people (organization scope) manage them; whoever presents a code (envsync.credential, the
// digest) can read and count the one invitation it names, which is how preview and accept find it. They are
// never deleted: a revoked, spent or expired invitation stays as the record of what was offered.
// `uses <= max_uses` is checked by the database, so however many accepts race, none exceeds the limit.
export const invitationSchema = `
CREATE TABLE IF NOT EXISTS envsync_invitations (
  id text PRIMARY KEY,
  digest text NOT NULL UNIQUE,
  organization_id text NOT NULL REFERENCES envsync_organizations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('administrator', 'member')),
  workspace_id text,
  workspace_role text CHECK (workspace_role IN ('maintainer', 'consumer', 'viewer')),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  max_uses integer NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (uses <= max_uses),
  CHECK ((workspace_id IS NULL) = (workspace_role IS NULL) AND (workspace_id IS NULL OR role = 'member')),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES envsync_workspaces(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS envsync_invitations_organization ON envsync_invitations(organization_id, created_at);
` + policies('envsync_invitations', [
  ['read', 'SELECT', `organization_id = ${organization} OR digest = ${credential}`],
  ['add', 'INSERT', null, `organization_id = ${organization}`],
  ['change', 'UPDATE', `organization_id = ${organization} OR digest = ${credential}`, `organization_id = ${organization} OR digest = ${credential}`],
]);

// Migration 12: which organization the projects file made. Seeding looks an organization up here, by the address its
// name in the file gives, and never by address alone: an organization a person made themselves, with the same address,
// is not the file's and gets none of its projects. Rows of organizations seeded before this step are filled in from
// their projects (by the address they have now). The row goes when the organization does.
export const seededOrganizationSchema = `
CREATE TABLE IF NOT EXISTS envsync_seeded_organizations (
  address text PRIMARY KEY,
  organization_id text NOT NULL UNIQUE REFERENCES envsync_organizations(id) ON DELETE CASCADE,
  seeded_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO envsync_seeded_organizations(address, organization_id)
  SELECT DISTINCT ON (o.id) o.address, o.id FROM envsync_organizations o
  JOIN envsync_projects p ON p.organization_id = o.id JOIN envsync_seeded_projects s ON s.file_project_id = p.id
  ON CONFLICT DO NOTHING;
` + policies('envsync_seeded_organizations', [
  ['read', 'SELECT', seed],
  ['add', 'INSERT', null, seed],
]);
