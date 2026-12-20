import {challengeExpired, policies} from './people-schema.mjs';

// Migration 19: resetting a person's second factors, and a security record for each account.
// Activity rows with no organization and no project become a person's own record: the events of their account, such as
// a key made or a second factor reset. Two scopes (transaction-local settings) open them:
//   envsync.user    also reads and adds that record, for rows of their own account only
//   envsync.reset   the id of one person whose second factors are being reset by someone allowed to. It opens only what a
//                   reset removes (their factors, waiting second steps and sessions), their memberships so the reset can
//                   see whether they belong elsewhere, and the record the reset writes. The server sets it after its checks,
//                   in the one transaction that does the reset; as with every scope, a compromised server could set its own.
const own = "current_setting('envsync.user', true)";
const reset = "current_setting('envsync.reset', true)";
const credential = "current_setting('envsync.credential', true)";
const maintenance = "current_setting('envsync.maintenance', true) = 'on'";
const startup = "current_setting('envsync.startup', true) = 'on'";
const orgScope = "organization_id = current_setting('envsync.organization', true)";
const seed = "current_setting('envsync.seed', true) = 'on'";
const sessionExpired = "(expires_at < now() OR created_at < now() - interval '7 days')";
const account = `organization_id IS NULL AND project IS NULL AND user_id IN (${own}, ${reset})`;
const retention = "make_interval(days => (SELECT value::int FROM envsync_settings WHERE key = 'activity_retention_days'))";
const mineWaiting = `purpose IN ('recovery', 'second-step') AND user_id = ${own}`;

/** The four policies of a table with a `user_id` column that only their person opens, and also a reset of that person for reading and removing. */
const ownedRows = table => policies(table, [
  ['read', 'SELECT', `user_id = ${own} OR user_id = ${reset}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own} OR user_id = ${reset}`],
]);

export const resetSchema = ownedRows('envsync_passkeys') + ownedRows('envsync_recovery_codes') + policies('envsync_totp', [
  ['read', 'SELECT', `user_id = ${own} OR ${startup} OR user_id = ${reset}`],
  ['add', 'INSERT', null, `user_id = ${own}`],
  ['change', 'UPDATE', `user_id = ${own}`, `user_id = ${own}`],
  ['remove', 'DELETE', `user_id = ${own} OR user_id = ${reset}`],
]) + policies('envsync_users', [
  ['change', 'UPDATE', `id = ${own} OR id = ${reset}`, `id = ${own} OR id = ${reset}`],
]) + policies('envsync_sessions', [
  ['read', 'SELECT', `digest = ${credential} OR user_id = ${own} OR user_id = ${reset} OR (${maintenance} AND ${sessionExpired})`],
  ['remove', 'DELETE', `digest = ${credential} OR user_id = ${own} OR user_id = ${reset} OR (${maintenance} AND ${sessionExpired})`],
]) + policies('envsync_challenges', [
  ['read', 'SELECT', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (${mineWaiting}) OR (purpose = 'second-step' AND user_id = ${reset})`],
  ['remove', 'DELETE', `digest = ${credential} OR (${maintenance} AND ${challengeExpired}) OR (${mineWaiting}) OR (purpose = 'second-step' AND user_id = ${reset})`],
]) + policies('envsync_members', [
  ['read', 'SELECT', `${orgScope} OR ${seed} OR user_id = ${own} OR user_id = ${reset}`],
]) + `
DROP POLICY IF EXISTS envsync_activity_read ON envsync_activity;
DROP POLICY IF EXISTS envsync_activity_add ON envsync_activity;
CREATE POLICY envsync_activity_read ON envsync_activity FOR SELECT USING (
  project = current_setting('envsync.project', true) OR ${orgScope} OR (${account})
  OR (${maintenance} AND occurred_at < now() - ${retention})
);
CREATE POLICY envsync_activity_add ON envsync_activity FOR INSERT WITH CHECK (
  project = current_setting('envsync.project', true) OR ${orgScope} OR (${account})
);
`;
