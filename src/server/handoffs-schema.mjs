import {policies} from './people-schema.mjs';
import {maxPayloadLength} from '../envelope.mjs';

// Migration 21: handoffs. A handoff is text the sender's browser or the CLI sealed before sending, so the payload here is
// ciphertext and the key never reaches the server. Only the SHA-256 of the link's token is stored. Scopes that open a row:
//   envsync.credential   the digest a request presented: that one handoff, to look at it or open it
//   envsync.user         the handoffs a person made
//   envsync.handoffs     'sweep': the retention job, which erases a payload at expiry and removes the marker seven days later
// A handoff made without an account has no creator, and can be seen only by the token that made it.
const own = "current_setting('envsync.user', true)";
const credential = "current_setting('envsync.credential', true)";
const sweep = "current_setting('envsync.handoffs', true) = 'sweep'";
const mine = `digest = ${credential} OR created_by = ${own}`;

export const handoffSchema = `
CREATE TABLE IF NOT EXISTS envsync_handoffs (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  id text NOT NULL UNIQUE,
  created_by text REFERENCES envsync_users(id) ON DELETE CASCADE,
  payload text CHECK (payload IS NULL OR (payload ~ '^[A-Za-z0-9_-]+$' AND char_length(payload) <= ${maxPayloadLength})),
  expires_at timestamptz NOT NULL,
  single_open boolean NOT NULL DEFAULT false,
  opened_at timestamptz,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS envsync_handoffs_creator ON envsync_handoffs(created_by, created_at DESC) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS envsync_handoffs_expiry ON envsync_handoffs(expires_at);
` + policies('envsync_handoffs', [
  ['read', 'SELECT', `${mine} OR (${sweep} AND expires_at <= now())`],
  ['add', 'INSERT', null, `created_by = ${own} OR (created_by IS NULL AND digest = ${credential})`],
  ['change', 'UPDATE', `${mine} OR (${sweep} AND expires_at <= now())`, `${mine} OR (${sweep} AND payload IS NULL)`],
  ['remove', 'DELETE', `${sweep} AND expires_at < now() - interval '7 days'`],
]);

// For grants, startup checks and isolation checks. Accounts mode only.
export const handoffTables = [
  {table: 'envsync_handoffs', policy: 'envsync_handoffs_read', since: 21, privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], custom: true},
];
