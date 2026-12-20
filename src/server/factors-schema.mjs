import {policies} from './people-schema.mjs';

// Migration 15: the authenticator app secret. It is stored only sealed with the key file, bound to its owner, so
// a copy in another person's row does not open. The row policies open a person's own row, and the startup scope
// lets the server see that a row exists (to know the key file is needed), which shows nothing a copy could use.
//   secret    the confirmed secret, sealed
//   pending   a secret shown for setup and not yet confirmed with a code, sealed
//   last_step the newest 30-second step already accepted; a code for it or an earlier step is never accepted again
const own = "current_setting('envsync.user', true)";
const startup = "current_setting('envsync.startup', true) = 'on'";

export const authenticatorSchema = `
CREATE TABLE IF NOT EXISTS envsync_totp (
  user_id text PRIMARY KEY REFERENCES envsync_users(id) ON DELETE CASCADE,
  secret text,
  pending text,
  last_step bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (secret IS NOT NULL OR pending IS NOT NULL)
);
` + policies('envsync_totp', [
  ['read', 'SELECT', `user_id = ${own} OR ${startup}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own}`],
]);

// For grants, startup checks and isolation checks. Accounts mode only.
export const factorTables = [
  {table: 'envsync_totp', policy: 'envsync_totp_read', since: 15, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
];
