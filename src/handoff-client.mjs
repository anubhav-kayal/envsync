// The CLI's side of handoffs: seals text here and sends only the sealed form, or fetches a sealed form and unseals it here.
// The key lives in the link's fragment and in this process, and is never sent. No error here quotes text, a key or a server answer.
import {handoffLink, lifetimes, maxHandoffBytes, openHandoff, parseHandoffLink, sealHandoff} from './envelope.mjs';
import {EnvSyncError} from './errors.mjs';
import {serverFailure, serverRequest, serverUrl} from './provider.mjs';
import {readJson} from './vault-client.mjs';

const units = {m: 60, h: 3600};

/** `30m`, `2h` or a plain number of seconds, as a lifetime in seconds; 5 minutes to 24 hours. */
export function readLifetime(text = '1h') {
  const found = /^([1-9]\d{0,5})([mhs]?)$/.exec(text);
  const seconds = found ? Number(found[1]) * (found[2] === 'm' || found[2] === 'h' ? units[found[2]] : 1) : NaN;
  if (!(seconds >= lifetimes.min && seconds <= lifetimes.max)) throw new EnvSyncError('Use a lifetime from 5m to 24h, such as 30m or 2h.');
  return seconds;
}

const gone = {
  handoff_expired: 'This handoff has expired.',
  handoff_withdrawn: 'The sender withdrew this handoff.',
  handoff_opened: 'This handoff could be opened once, and it was opened already.',
  handoff_unknown: 'No handoff has this link.',
};

/** The problem code of an error answer, or null. Nothing else of the body is read. */
async function problemCode(response) {
  try {
    const body = await readJson(response, 4096);
    return typeof body?.code === 'string' ? body.code : null;
  } catch {
    return null;
  }
}

/**
 * Seals text and makes a handoff. Needs ENVSYNC_ACCESS_KEY, a personal key with `handoffs:write`. Returns the link that
 * carries the key in its fragment, and when it ends.
 * @param {{address: string, key: string, text: string, lifetime: number, singleOpen: boolean}} input
 * @param {typeof fetch} [request]
 */
export async function createHandoffLink({address, key, text, lifetime, singleOpen}, request = fetch) {
  if (!key) throw new EnvSyncError('Set ENVSYNC_ACCESS_KEY to a personal key that may make handoffs.');
  if (!text || Buffer.byteLength(text) > maxHandoffBytes) throw new EnvSyncError('A handoff holds 1 byte to 32 KiB of text.');
  const url = serverUrl(address, '/v1/handoffs');
  const sealed = await sealHandoff(text);
  const response = await serverRequest(request, url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json'},
    body: JSON.stringify({payload: sealed.payload, lifetime, singleOpen}),
  });
  if (response.status === 409) throw new EnvSyncError('You have as many live handoffs as one may have. Withdraw one first.');
  if (!response.ok) await serverFailure(response, 'The handoff was not made.');
  const body = await readJson(response, 4096);
  if (typeof body?.token !== 'string' || typeof body.expiresAt !== 'string') throw new EnvSyncError('The EnvSync server sent an answer this version does not read.');
  const origin = new URL(url).origin;
  return {link: handoffLink(origin, body.token, sealed.key), expiresAt: new Date(body.expiresAt).toISOString()};
}

/**
 * Opens a handoff from its link and returns the text. A bare `token/key` needs `address`. A single-open handoff is used up.
 * @param {{link: string, address?: string}} input
 * @param {typeof fetch} [request]
 */
export async function openHandoffLink({link, address}, request = fetch) {
  const parsed = parseHandoffLink(link);
  if (!parsed) throw new EnvSyncError('That is not a handoff link.');
  let where = address;
  if (/^https?:\/\//i.test(link.trim())) {
    try {
      where = new URL(link.trim()).origin;
    } catch {
      throw new EnvSyncError('That is not a handoff link.');
    }
  }
  if (!where) throw new EnvSyncError('Give the whole link, or the server with --address.');
  const response = await serverRequest(request, serverUrl(where, '/v1/handoffs/open'), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {'content-type': 'application/json', accept: 'application/json'}, body: JSON.stringify({token: parsed.token}),
  });
  if (!response.ok) {
    const code = await problemCode(response);
    if (code && Object.hasOwn(gone, code)) throw new EnvSyncError(gone[code]);
    await serverFailure(response, 'The handoff could not be opened.');
  }
  const body = await readJson(response, 80 * 1024);
  if (typeof body?.payload !== 'string') throw new EnvSyncError('The EnvSync server sent an answer this version does not read.');
  try {
    return await openHandoff(body.payload, parsed.key);
  } catch {
    throw new EnvSyncError('The handoff could not be opened with this link. Check that the whole link was copied.');
  }
}
