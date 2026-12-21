/**
 * Removes every second factor a person has, their recovery codes, any second step waiting for them and every session, and
 * marks them as having no factor. After this they sign in with their password alone and set up new factors, and anyone
 * holding a stolen session loses it. Runs inside the caller's transaction, once the caller has decided it may.
 * @param {{query(sql: string, args?: unknown[]): Promise<unknown>}} client
 * @param {string} userId
 */
export async function wipeFactors(client, userId) {
  await client.query('DELETE FROM envsync_totp WHERE user_id = $1', [userId]);
  await client.query('DELETE FROM envsync_passkeys WHERE user_id = $1', [userId]);
  await client.query('DELETE FROM envsync_recovery_codes WHERE user_id = $1', [userId]);
  await client.query("DELETE FROM envsync_challenges WHERE purpose = 'second-step' AND user_id = $1", [userId]);
  await client.query('DELETE FROM envsync_sessions WHERE user_id = $1', [userId]);
  await client.query('UPDATE envsync_users SET has_factor = false WHERE id = $1', [userId]);
}
