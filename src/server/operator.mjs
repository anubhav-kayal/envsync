import {randomInt} from 'node:crypto';
import {recordAccountEvent} from './activity.mjs';
import {wipeFactors} from './factor-reset.mjs';
import {rekey} from './rekey.mjs';
import {tokenDigest} from './sessions.mjs';

// One-time codes for what only an operator may start: the first owner (setup) and a forgotten password
// (recovery). They are stored as digests in envsync_challenges, so the database never holds a usable code.

/** No 0, 1, I, L or O, so a code read aloud or copied by hand is not misread. */
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const hours = {setup: 24, recovery: 1};

/** Four groups of four, about 79 bits: too many to guess, and short enough to type. */
export function newCode() {
  const group = () => Array.from({length: 4}, () => alphabet[randomInt(alphabet.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

/** The code as typed: case, spaces and hyphens do not matter. Returns null when it cannot be a code. */
export function normalizeCode(text) {
  if (typeof text !== 'string' || text.length > 64) return null;
  const plain = text.toUpperCase().replace(/[\s-]/g, '');
  return plain.length === 16 && [...plain].every(letter => alphabet.includes(letter)) ? plain : null;
}

/** The key a code is stored under. The purpose is part of it, so a code of one kind never opens another. */
export const codeDigest = (purpose, plain) => tokenDigest(purpose + ':' + plain);

/** Every command the operator runs with the owner role. The server's entry point reads this list, so a new one is never forgotten there. */
export const operatorCommands = ['setup', 'recover', 'reset-factors', 'rekey'];

/** A person's mistake at the command line; the message is safe to print. */
export class OperatorError extends Error {}

/**
 * Stores a new code and returns it. Runs with the owner role, outside the server.
 * @param {{query(sql: string, args?: unknown[]): Promise<{rows: any[]}>}} admin
 * @param {{purpose: 'setup' | 'recovery', userId?: string | null, data?: object}} options
 */
export async function issueCode(admin, {purpose, userId = null, data = {}}) {
  const code = newCode();
  await admin.query(`INSERT INTO envsync_challenges(digest, purpose, user_id, data, expires_at)
    VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))`,
  [codeDigest(purpose, normalizeCode(code)), purpose, userId, data, hours[purpose]]);
  return code;
}

/** Organization names for a setup code: a short list of distinct, plain names. */
export function organizationNames(names) {
  const list = names.map(name => name.trim()).filter(Boolean);
  if (list.length > 20) throw new OperatorError('Name at most 20 organizations.');
  for (const name of list) {
    if ([...name].length > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new OperatorError('Organization names are at most 100 characters, with no control characters.');
  }
  if (new Set(list.map(name => name.toLowerCase())).size !== list.length) throw new OperatorError('Each organization name must be different.');
  return list;
}

/**
 * The operator commands, run with ADMIN_DATABASE_URL:
 *   setup [organization name...]   a one-time code for the first owner, valid 24 hours; the named
 *                                  organizations are claimed by whoever redeems it
 *   recover <email>                a one-time code to set a new password, valid one hour
 *   reset-factors <email>          removes every second factor, recovery code and session of that person, for a person
 *                                  who belongs to several organizations, whom no single owner may reset
 *   rekey                          seals stored values and authenticator secrets again with the active key of the key file,
 *                                  in batches that can be stopped and run again; the old keys stay in the file until it reports none left
 * @param {string[]} args the command and its arguments
 * @param {{query(sql: string, args?: unknown[]): Promise<{rows: any[]}>, connect?: () => Promise<any>}} admin
 * @param {(line: string) => void} print
 * @param {{keyring?: import('./keyring.mjs').Keyring | null}} [options] the key file's keys, for the commands that need them
 */
export async function runOperator([command, ...rest], admin, print = console.log, {keyring = null} = {}) {
  if (command === 'setup') {
    const organizations = organizationNames(rest);
    const code = await issueCode(admin, {purpose: 'setup', data: {organizations}});
    print('Setup code (works once, for 24 hours): ' + code);
    print(organizations.length
      ? 'Whoever redeems it will own: ' + organizations.join(', ') + '.'
      : 'Whoever redeems it creates the first account.');
    return;
  }
  if (command === 'recover') {
    if (rest.length !== 1) throw new OperatorError('Usage: recover <email>');
    const email = rest[0].trim().toLowerCase();
    const {rows: [user]} = await admin.query('SELECT id FROM envsync_users WHERE sign_in_email = $1', [email]);
    if (!user) throw new OperatorError('No password account uses that address.');
    // One live code per person: issuing a new one withdraws the last.
    await admin.query("DELETE FROM envsync_challenges WHERE purpose = 'recovery' AND user_id = $1", [user.id]);
    const code = await issueCode(admin, {purpose: 'recovery', userId: user.id});
    print('Recovery code (works once, for one hour): ' + code);
    print('Give it to the person, who sets a new password with it. Their other sessions end when they do.');
    return;
  }
  if (command === 'reset-factors') {
    if (rest.length !== 1) throw new OperatorError('Usage: reset-factors <email>');
    const email = rest[0].trim().toLowerCase();
    const {rows: users} = await admin.query('SELECT id, name, has_factor FROM envsync_users WHERE sign_in_email = $1 OR email = $1', [email]);
    if (users.length !== 1) throw new OperatorError(users.length ? 'More than one account uses that address.' : 'No account uses that address.');
    const [user] = users;
    if (!user.has_factor) throw new OperatorError('That account has no second factor to reset.');
    // One connection for the whole reset, so a pool cannot split it: it is all removed and recorded, or nothing is.
    const client = typeof admin.connect === 'function' ? await admin.connect() : admin;
    try {
      await client.query('BEGIN');
      await wipeFactors(client, user.id);
      await recordAccountEvent(client, user.id, {actor: {kind: 'operator', id: 'operator', label: 'Operator'}, action: 'factors.reset', subject: {kind: 'account', id: user.id, label: user.name}});
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release?.();
    }
    print('Removed every second factor, recovery code and session of that account.');
    print('The person signs in with their password and sets up new factors. The reset is in their security record.');
    return;
  }
  if (command === 'rekey') {
    if (rest.length) throw new OperatorError('Usage: rekey');
    if (!keyring) throw new OperatorError('Set ENVSYNC_KEYS_FILE to the key file, with the old keys and the new active key.');
    const done = await rekey(admin, keyring, {print});
    if (done.blocked) throw new OperatorError('Not everything could be sealed again.');
    return;
  }
  throw new OperatorError('Commands: setup [organization name...], recover <email>, reset-factors <email>, rekey.');
}
