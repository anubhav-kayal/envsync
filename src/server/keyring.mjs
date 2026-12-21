import {createCipheriv, createDecipheriv, hkdfSync, randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {ConfigError} from './migrations.mjs';

// The key file is {"active": "k2", "keys": {"k1": "...", "k2": "..."}}. Each key is 32 random bytes in base64.
// There are no passphrases. A secret is sealed with AES-256-GCM under a subkey that HKDF-SHA256 derives for its
// purpose and scope, and its associated data names the purpose, scope, environment and name, so a ciphertext
// copied to another row, another person or another project fails to open instead of being read there.
// Not detected: an older ciphertext restored to the same row opens, because it was genuinely sealed for it.

const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;
const maxKeys = 16;
const idPattern = /^[A-Za-z0-9_-]{1,32}$/;
const purposePattern = /^[a-z][a-z-]{0,31}$/;
const base64Pattern = /^[A-Za-z0-9+/_-]{43}=?$/;

/** A sealed value could not be opened: wrong key, another place, or damage. Says nothing more, on purpose. */
export class SealError extends Error {
  constructor() {
    super('This sealed value cannot be opened.');
    this.name = 'SealError';
  }
}

/**
 * Checks the parsed key file and returns its keys as bytes. The messages name a problem the operator can fix
 * and never repeat any of the file.
 * @param {unknown} data
 * @returns {{active: string, keys: Map<string, Buffer>}}
 */
export function parseKeyFile(data) {
  const fail = message => { throw new ConfigError('The key file ' + message); };
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('must be a JSON object with "active" and "keys".');
  const {active, keys} = /** @type {Record<string, unknown>} */ (data);
  if (typeof active !== 'string' || !idPattern.test(active)) fail('needs "active", the name of the key to seal with.');
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) fail('needs "keys", an object of key names and keys.');
  const entries = Object.entries(/** @type {Record<string, unknown>} */ (keys));
  if (entries.length < 1 || entries.length > maxKeys) fail('must hold between 1 and ' + maxKeys + ' keys.');
  const parsed = new Map();
  for (const [id, text] of entries) {
    if (!idPattern.test(id)) fail('has a key name that is not 1 to 32 letters, digits, hyphens or underscores.');
    if (typeof text !== 'string' || !base64Pattern.test(text)) fail('has key "' + id + '" that is not 32 bytes in base64.');
    const bytes = Buffer.from(/** @type {string} */ (text), 'base64');
    if (bytes.length !== keyBytes) fail('has key "' + id + '" that is not 32 bytes in base64.');
    for (const other of parsed.values()) if (other.equals(bytes)) fail('has two names for one key.');
    parsed.set(id, bytes);
  }
  if (!parsed.has(active)) fail('names an active key that is not in "keys".');
  return {active: /** @type {string} */ (active), keys: parsed};
}

/** Where a sealed value belongs. Every field is part of what must match for it to open. */
const contextBytes = ({purpose, scope = '', environment = '', name = ''}) => {
  if (!purposePattern.test(purpose)) throw new Error('Invalid seal purpose.');
  return Buffer.from(JSON.stringify(['envsync-seal-v1', purpose, String(scope), String(environment), String(name)]));
};

/**
 * @param {{active: string, keys: Map<string, Buffer>}} parsed
 */
export function createKeyring({active, keys}) {
  const subkey = (id, purpose, scope) => Buffer.from(hkdfSync('sha256', /** @type {Buffer} */ (keys.get(id)),
    'envsync-subkey-v1', JSON.stringify([purpose, String(scope ?? '')]), keyBytes));
  /** The name of the key a sealed value was made with, or null when the text is not a sealed value. */
  const keyIdOf = sealed => {
    const parts = typeof sealed === 'string' ? sealed.split('.') : [];
    return parts.length === 4 && parts[0] === 'v1' && idPattern.test(parts[1]) ? parts[1] : null;
  };
  return {
    activeId: active,
    ids: [...keys.keys()],
    has: id => keys.has(id),
    keyIdOf,
    /**
     * Seals bytes or text for one place with the active key, or with `keyId` when a rekey asks for another.
     * @param {Buffer | string} plain
     * @param {{purpose: string, scope?: string, environment?: string, name?: string}} context
     */
    seal(plain, context, keyId = active) {
      if (!keys.has(keyId)) throw new Error('Unknown key.');
      const nonce = randomBytes(nonceBytes);
      const cipher = createCipheriv('aes-256-gcm', subkey(keyId, context.purpose, context.scope), nonce);
      cipher.setAAD(contextBytes(context));
      const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
      return ['v1', keyId, nonce.toString('base64url'), body.toString('base64url')].join('.');
    },
    /**
     * Opens a sealed value for the place it was sealed for. Throws SealError for anything else.
     * @param {string} sealed
     * @param {{purpose: string, scope?: string, environment?: string, name?: string}} context
     * @returns {Buffer}
     */
    open(sealed, context) {
      const id = keyIdOf(sealed);
      try {
        if (!id || !keys.has(id)) throw new SealError();
        const [, , nonceText, bodyText] = sealed.split('.');
        const nonce = Buffer.from(nonceText, 'base64url');
        const body = Buffer.from(bodyText, 'base64url');
        if (nonce.length !== nonceBytes || body.length < tagBytes) throw new SealError();
        const decipher = createDecipheriv('aes-256-gcm', subkey(id, context.purpose, context.scope), nonce);
        decipher.setAAD(contextBytes(context));
        decipher.setAuthTag(body.subarray(body.length - tagBytes));
        return Buffer.concat([decipher.update(body.subarray(0, body.length - tagBytes)), decipher.final()]);
      } catch {
        throw new SealError();
      }
    },
  };
}

/** @typedef {ReturnType<typeof createKeyring>} Keyring */

/** Reads and checks the key file at `path`. Problems are ConfigErrors that never repeat the file's contents. */
export async function loadKeyring(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new ConfigError('The key file named by ENVSYNC_KEYS_FILE cannot be read.');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ConfigError('The key file is not valid JSON.');
  }
  return createKeyring(parseKeyFile(data));
}
