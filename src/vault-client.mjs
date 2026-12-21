// The CLI's side of the vault: reads one environment's stored values from an EnvSync server with an access key. A value
// goes from the response into the caller's hands and nowhere else, and no error here is built from a response body.
import {writeFileSync} from 'node:fs';
import {EnvSyncError} from './errors.mjs';
import {serverFailure, serverRequest, serverUrl} from './provider.mjs';
import {maxResponseBytes, nameShape} from './vault-limits.mjs';

const projectShape = /^[A-Za-z0-9_.-]{1,100}$/;
const slugShape = /^[a-z0-9][a-z0-9-]{0,39}$/;
const unreachable = 'Could not reach the EnvSync server. Check the address and that it is running.';

/**
 * Where one environment lives, checked before anything is sent.
 * @param {{address: string, project?: string, environment?: string, key?: string}} where
 * @param {string} [route] what follows the environment's address, such as `/values?format=json`
 */
export function environmentUrl({address, project, environment, key}, route = '/values') {
  if (!key) throw new EnvSyncError('Set ENVSYNC_ACCESS_KEY to an access key.');
  if (typeof project !== 'string' || !projectShape.test(project) || ['.', '..'].includes(project)) throw new EnvSyncError('Select a project with --project.');
  if (typeof environment !== 'string' || !slugShape.test(environment)) throw new EnvSyncError('Select an environment with --environment: lower-case letters, digits and hyphens.');
  const url = serverUrl(address, '/v1/projects/' + project + '/environments/' + environment + route.split('?')[0]);
  url.search = route.includes('?') ? route.slice(route.indexOf('?')) : '';
  return url;
}

/** Reads a JSON answer of at most `limit` bytes. A body that is not JSON is named, never quoted. */
async function readJson(response, limit) {
  const chunks = [];
  let size = 0;
  try {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new EnvSyncError('The EnvSync server sent more than an environment can hold.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
  } catch (error) {
    if (error instanceof EnvSyncError) throw error;
    throw new EnvSyncError(error?.name === 'TimeoutError' ? 'The EnvSync server did not answer in time.' : unreachable);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new EnvSyncError('The EnvSync server sent an answer that is not JSON.');
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The stored values of an environment, in entry order, with the revision they belong to. Needs a key that may read values.
 * @param {{address: string, project: string, environment: string, key: string}} where
 * @param {typeof fetch} [request]
 * @returns {Promise<{revision: number, entries: [string, string][]}>}
 */
export async function readValues(where, request = fetch) {
  const url = environmentUrl(where, '/values?format=json');
  const response = await serverRequest(request, url, {
    headers: {authorization: 'Bearer ' + where.key, accept: 'application/json'}, redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) await serverFailure(response, 'Could not read the stored values.');
  const body = await readJson(response, maxResponseBytes);
  const wrong = () => new EnvSyncError('The EnvSync server sent values in a shape this version does not read.');
  if (!isObject(body) || !Number.isSafeInteger(body.revision) || !isObject(body.values)) throw wrong();
  const entries = Object.entries(body.values);
  for (const [name, value] of entries) if (!nameShape.test(name) || typeof value !== 'string') throw wrong();
  return {revision: body.revision, entries};
}

/**
 * Writes a file that does not exist yet, readable by its owner only. An existing file, or a link in its place, is
 * never written through, and nothing is created when the text is not ready.
 * @param {string} file
 * @param {string} text
 */
export function writeNewFile(file, text) {
  try {
    writeFileSync(file, text, {flag: 'wx', mode: 0o600});
  } catch (error) {
    if (error?.code === 'EEXIST') throw new EnvSyncError('Refusing to overwrite ' + JSON.stringify(file) + '. Choose a new file name or remove it first.');
    throw new EnvSyncError('Could not create ' + JSON.stringify(file) + '. Check that its folder exists and can be written.');
  }
}
