import {challengeExpired, policies} from './people-schema.mjs';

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
  {table: 'envsync_recovery_codes', policy: 'envsync_recovery_codes_read', since: 16, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
  {table: 'envsync_passkeys', policy: 'envsync_passkeys_read', since: 18, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
];

// Migration 16: recovery codes, eight at a time, for a person who has lost their authenticator. Only a digest of each
// is stored, and a spent code keeps its row with the time it was spent. Codes belong to the second-factor rule, not to
// password recovery, which uses operator-issued codes in envsync_challenges.
export const recoveryCodeSchema = `
CREATE TABLE IF NOT EXISTS envsync_recovery_codes (
  digest text PRIMARY KEY,
  user_id text NOT NULL REFERENCES envsync_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS envsync_recovery_codes_user ON envsync_recovery_codes(user_id);
` + policies('envsync_recovery_codes', [
  ['read', 'SELECT', `user_id = ${own}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own}`],
]);

// Migration 17: a sign-in that passed its first step waits for the second as a challenge row, found by the digest of a
// secret cookie. It is not a session, so nothing that reads sessions can ever see it. A person's own waiting second
// steps may also be read and removed by them, which is how a password change withdraws them.
const credential = "current_setting('envsync.credential', true)";
const maintenance = "current_setting('envsync.maintenance', true) = 'on'";
const mineWaiting = `purpose IN ('recovery', 'second-step') AND user_id = ${own}`;
export const secondStepSchema = policies('envsync_challenges', [
  ['read', 'SELECT', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (${mineWaiting})`],
  ['remove', 'DELETE', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (${mineWaiting})`],
]);

// Migration 18: passkeys, a second factor next to the authenticator app. Only the public half is kept, so nothing here
// can sign anyone in by itself. `id` is the credential id the browser reports, so one passkey cannot be added twice, to
// one person or to two. The counter is the newest value an assertion showed; a passkey that counts must never go back.
// Passkey challenges are rows of envsync_challenges under a digest, like every other one-time secret.
export const passkeySchema = `
CREATE TABLE IF NOT EXISTS envsync_passkeys (
  id text PRIMARY KEY CHECK (id <> ''),
  user_id text NOT NULL REFERENCES envsync_users(id) ON DELETE CASCADE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  name text NOT NULL CHECK (name <> ''),
  device_type text NOT NULL DEFAULT 'singleDevice',
  backed_up boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS envsync_passkeys_user ON envsync_passkeys(user_id);
` + policies('envsync_passkeys', [
  ['read', 'SELECT', `user_id = ${own}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own}`],
]);
