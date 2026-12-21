// The handoff envelope: what the sender's browser or the CLI seals before anything is sent, and what the opener unseals.
// Plain JavaScript on Web Crypto, which both Node and the browser have, so one module serves both. AES-256-GCM with a fresh
// key and nonce for each handoff. The key is never sent to the server: it travels only in the link's fragment.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

/** The most text one handoff carries, in UTF-8 bytes. */
export const maxHandoffBytes = 32 * 1024;
/** The sealed form is the nonce, the text and a 16-byte tag, as base64url; the server accepts no more than this. */
export const maxPayloadLength = Math.ceil((12 + maxHandoffBytes + 16) * 4 / 3) + 4;
export const lifetimes = {min: 300, max: 86400};

/** @param {Uint8Array} bytes */
export const toBase64Url = bytes => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

/** @param {string} text @returns {Uint8Array<ArrayBuffer>} */
export function fromBase64Url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url');
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - text.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

/**
 * Seals text. Returns the payload for the server and the key for the link's fragment; the two are useless apart.
 * @param {string} text
 * @returns {Promise<{payload: string, key: string}>}
 */
export async function sealHandoff(text) {
  const bytes = encoder.encode(String(text));
  if (!bytes.length || bytes.length > maxHandoffBytes) throw new Error('size');
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce}, key, bytes));
  const payload = new Uint8Array(nonce.length + sealed.length);
  payload.set(nonce);
  payload.set(sealed, nonce.length);
  return {payload: toBase64Url(payload), key: toBase64Url(raw)};
}

/**
 * Unseals a payload with the key from the fragment. A wrong key or a changed payload throws, saying only that it failed.
 * @param {string} payload
 * @param {string} key
 * @returns {Promise<string>}
 */
export async function openHandoff(payload, key) {
  try {
    const bytes = fromBase64Url(payload);
    const raw = fromBase64Url(key);
    if (raw.length !== 32 || bytes.length < 12 + 16 + 1) throw new Error('shape');
    const imported = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    return decoder.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, imported, bytes.slice(12)));
  } catch {
    throw new Error('The handoff could not be opened with this link.');
  }
}

/** The link a sender shares: the token finds the handoff, and the key after the second slash never leaves the fragment. */
export const handoffLink = (origin, token, key) => origin.replace(/\/+$/, '') + '/#/handoff/' + token + '/' + key;

/**
 * Reads a link, or a bare `token/key`, into its two parts; null for anything else.
 * @param {string} text
 * @returns {{token: string, key: string} | null}
 */
export function parseHandoffLink(text) {
  const found = /(?:#\/handoff\/|^)(hand-[A-Za-z0-9_-]{22})\/([A-Za-z0-9_-]{43})$/.exec(String(text).trim());
  return found ? {token: found[1], key: found[2]} : null;
}
