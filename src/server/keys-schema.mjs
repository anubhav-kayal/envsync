// Migration 14: what the key file was last known to hold. Each key in the file gets one row holding a fixed
// known text sealed with that key, so a wrong, swapped or edited key file is found at startup instead of when a
// person first fails to sign in. Plain grants only, no row policies: the table holds no personal rows and
// nothing in it opens without the key. The runtime role may read and add rows; only the owner role, during a
// rekey, may remove one.
export const keyChecksSchema = `
CREATE TABLE IF NOT EXISTS envsync_key_checks (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[A-Za-z0-9_-]{1,32}$'),
  sealed text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

// For grants and startup checks. Accounts mode only.
export const keyTables = [
  {table: 'envsync_key_checks', since: 14, privileges: ['SELECT', 'INSERT']},
];
