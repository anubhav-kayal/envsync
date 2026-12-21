// Migration 6: people and sign-in sessions, used only in accounts mode. Every table has row policies
// keyed by a transaction-local setting, so a statement sees only what its scope opens:
//   envsync.user        a signed-in person: their account, identities, password, sessions
//   envsync.login       a sign-in address: reads the user row that has it (nothing else)
//   envsync.identity    "issuer, newline, subject": reads that one identity row
//   envsync.credential  the digest of a cookie or one-time code: reads that one row
//   envsync.maintenance rows already past expiry, for deletion only
// Cookies and codes are stored only as SHA-256 digests. As with the project tables, this is defence in
// depth: a compromised server can set its own scope.

/** Sessions end after seven days whatever their activity; expires_at is the idle limit. */
export const sessionExpired = "(expires_at < now() OR created_at < now() - interval '7 days')";
export const challengeExpired = '(expires_at < now())';

const own = "current_setting('envsync.user', true)";
const login = "current_setting('envsync.login', true)";
const identity = "current_setting('envsync.identity', true)";
const credential = "current_setting('envsync.credential', true)";
const maintenance = "current_setting('envsync.maintenance', true) = 'on'";

export const policies = (table, list) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;\n` + list.map(([name, command, using, check]) => `
DROP POLICY IF EXISTS ${table}_${name} ON ${table};
CREATE POLICY ${table}_${name} ON ${table} FOR ${command}${using ? ' USING (' + using + ')' : ''}${check ? ' WITH CHECK (' + check + ')' : ''};`).join('') + '\n';

export const peopleSchema = `
CREATE TABLE IF NOT EXISTS envsync_users (
  id text PRIMARY KEY,
  email text CHECK (email <> '' AND email = lower(email)),
  email_verified boolean NOT NULL DEFAULT false CHECK (NOT email_verified OR email IS NOT NULL),
  sign_in_email text CHECK (sign_in_email <> '' AND sign_in_email = lower(sign_in_email)),
  name text NOT NULL DEFAULT '',
  has_factor boolean NOT NULL DEFAULT false,
  last_organization text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A verified address belongs to one person. Password sign-in addresses are unique on their own, so an
-- unverified registration can never block the real owner of that address from signing up through OIDC.
CREATE UNIQUE INDEX IF NOT EXISTS envsync_users_verified_email ON envsync_users(email) WHERE email_verified;
CREATE UNIQUE INDEX IF NOT EXISTS envsync_users_sign_in_email ON envsync_users(sign_in_email) WHERE sign_in_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS envsync_users_email ON envsync_users(email) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS envsync_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id text NOT NULL REFERENCES envsync_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject),
  CHECK (issuer <> '' AND position(E'\\n' in issuer) = 0 AND subject <> '')
);
CREATE INDEX IF NOT EXISTS envsync_identities_user ON envsync_identities(user_id);

CREATE TABLE IF NOT EXISTS envsync_credentials (
  user_id text PRIMARY KEY REFERENCES envsync_users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS envsync_sessions (
  digest text PRIMARY KEY,
  user_id text NOT NULL REFERENCES envsync_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  authenticated_at timestamptz NOT NULL DEFAULT now(),
  second_factor_at timestamptz,
  verified_until timestamptz,
  label text NOT NULL DEFAULT '',
  address text
);
CREATE INDEX IF NOT EXISTS envsync_sessions_user ON envsync_sessions(user_id);
CREATE INDEX IF NOT EXISTS envsync_sessions_expires ON envsync_sessions(expires_at);
CREATE INDEX IF NOT EXISTS envsync_sessions_created ON envsync_sessions(created_at);

CREATE TABLE IF NOT EXISTS envsync_challenges (
  digest text PRIMARY KEY,
  purpose text NOT NULL,
  session_digest text,
  user_id text REFERENCES envsync_users(id) ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS envsync_challenges_expires ON envsync_challenges(expires_at);
CREATE INDEX IF NOT EXISTS envsync_challenges_user ON envsync_challenges(user_id);
` + policies('envsync_users', [
  ['read', 'SELECT', `id = ${own} OR sign_in_email = ${login} OR email = ${login}`],
  ['add', 'INSERT', null, `id = ${own}`],
  ['change', 'UPDATE', `id = ${own}`, `id = ${own}`],
]) + policies('envsync_identities', [
  ['read', 'SELECT', `user_id = ${own} OR issuer || E'\\n' || subject = ${identity}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own}`],
]) + policies('envsync_credentials', [
  ['read', 'SELECT', `user_id = ${own}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own}`],
]) + policies('envsync_sessions', [
  ['read', 'SELECT', `digest = ${credential} OR user_id = ${own} OR (${maintenance} AND ${sessionExpired})`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `digest = ${credential} OR user_id = ${own}`, `digest = ${credential} OR user_id = ${own}`],
  ['remove', 'DELETE', `digest = ${credential} OR user_id = ${own} OR (${maintenance} AND ${sessionExpired})`],
]) + policies('envsync_challenges', [
  ['read', 'SELECT', `digest = ${credential} OR (${maintenance} AND ${challengeExpired})`],
  ['add', 'INSERT', null, `digest = ${credential}`],
  ['remove', 'DELETE', `digest = ${credential} OR (${maintenance} AND ${challengeExpired})`],
]);

// Migration 7: a person may withdraw their own outstanding recovery codes, which a password change does.
// Nothing else of anyone's can be deleted this way, and a code still cannot be read by anything but its digest.
// Deleting a row needs the right to see it, so the read policy opens the same rows (digests only; no code is stored).
export const recoveryWithdrawalSchema = policies('envsync_challenges', [
  ['read', 'SELECT', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (purpose = 'recovery' AND user_id = ${own})`],
  ['remove', 'DELETE', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (purpose = 'recovery' AND user_id = ${own})`],
]);

// Tables that exist for accounts mode. Kept apart from the project tables so today's mode neither
// needs their grants nor checks them at startup.
export const accountTables = [
  {table: 'envsync_users', policy: 'envsync_users_read', since: 6, privileges: ['SELECT', 'INSERT', 'UPDATE'], custom: true},
  {table: 'envsync_identities', policy: 'envsync_identities_read', since: 6, privileges: ['SELECT', 'INSERT', 'DELETE'], custom: true},
  {table: 'envsync_credentials', policy: 'envsync_credentials_read', since: 6, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
  {table: 'envsync_sessions', policy: 'envsync_sessions_read', since: 6, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
  {table: 'envsync_challenges', policy: 'envsync_challenges_read', since: 6, privileges: ['SELECT', 'INSERT', 'DELETE'], custom: true},
];
