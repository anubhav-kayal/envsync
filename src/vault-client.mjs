// The CLI's side of the vault: reads one environment's stored values from an EnvSync server with an access key. A value
// goes from the response into the caller's hands and nowhere else, and no error here is built from a response body.
import {closeSync, lstatSync, openSync, readFileSync, statSync, unlinkSync, writeSync} from 'node:fs';
import {parseDotenv} from './dotenv.mjs';
import {EnvSyncError} from './errors.mjs';
import {serverFailure, serverRequest, serverUrl} from './provider.mjs';
import {keyPattern} from './scan.mjs';
import {entryBytes, maxDotenvBytes, maxEnvironmentBytes, maxKeys, maxResponseBytes, maxValueLength, nameShape} from './vault-limits.mjs';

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
export async function readJson(response, limit) {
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

/** Whether anything, a dangling link included, sits at a path. */
function exists(file) {
  try {
    lstatSync(file);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Writes a file that does not exist yet, readable by its owner only. An existing file, or a link in its place, is
 * never written through, and nothing is created when the text is not ready.
 * @param {string} file
 * @param {string} text
 * @param {(descriptor: number, bytes: Buffer, offset: number) => number} [write] the writer, replaceable in tests
 */
export function writeNewFile(file, text, write = writeSync) {
  let descriptor;
  try {
    // 'wx' already refuses an existing path, a dangling link included, on Linux and macOS. Windows follows a dangling
    // link instead, so anything at the path, a link of any kind included, is refused first on every system.
    if (exists(file)) throw Object.assign(new Error('exists'), {code: 'EEXIST'});
    descriptor = openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') throw new EnvSyncError('Refusing to overwrite ' + JSON.stringify(file) + '. Choose a new file name or remove it first.');
    throw new EnvSyncError('Could not create ' + JSON.stringify(file) + '. Check that its folder exists and can be written.');
  }
  try {
    const bytes = Buffer.from(text);
    for (let done = 0; done < bytes.length;) done += write(descriptor, bytes, done);
  } catch {
    // The file is ours (it did not exist), so a partial one is removed rather than left to be loaded later.
    closeSync(descriptor);
    descriptor = undefined;
    try { unlinkSync(file); } catch {}
    throw new EnvSyncError('Could not write ' + JSON.stringify(file) + ' completely, so it was removed. Check the free space.');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/**
 * The names an environment stores, with its revision. No value is read, so a key that may only see names can plan a push.
 * @param {{address: string, project: string, environment: string, key: string}} where
 * @param {typeof fetch} [request]
 * @returns {Promise<{revision: number, names: string[]}>}
 */
export async function readNames(where, request = fetch) {
  const response = await serverRequest(request, environmentUrl(where, '/values?format=names'), {
    headers: {authorization: 'Bearer ' + where.key, accept: 'application/json'}, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) await serverFailure(response, 'Could not read the stored names.');
  const body = await readJson(response, maxResponseBytes);
  if (!isObject(body) || !Number.isSafeInteger(body.revision) || !Array.isArray(body.names) || body.names.some(item => typeof item?.name !== 'string')) {
    throw new EnvSyncError('The EnvSync server sent names in a shape this version does not read.');
  }
  return {revision: body.revision, names: body.names.map(item => item.name)};
}

/**
 * The text of a dotenv file for `push`, which must be a regular file of a size an environment can come to.
 * @param {string | undefined} file
 */
export function readDotenvFile(file) {
  if (!file) throw new EnvSyncError('Select the dotenv file to push with --file.');
  const info = statSync(file, {throwIfNoEntry: false});
  if (!info?.isFile() || info.size > maxDotenvBytes) throw new EnvSyncError('Cannot read ' + JSON.stringify(file) + '. Expected a regular file of at most ' + maxDotenvBytes / 1048576 + ' MiB.');
  return readFileSync(file, 'utf8');
}

/**
 * Reads dotenv text for `push`. A line whose meaning depends on the loader stops everything: nothing is guessed. The
 * answer carries names and line numbers, never a value, and whatever the vault would refuse is refused here first.
 * @param {string} text
 * @returns {[string, string][]}
 */
export function pushEntries(text) {
  const {values, findings} = parseDotenv(text, {flagHash: true, backticks: true});
  if (findings.length) {
    const shown = findings.slice(0, 10).map(({rule, key, line}) => 'line ' + line + ' (' + rule + (key ? ', ' + key : '') + ')');
    throw new EnvSyncError('Stopped: these lines are ambiguous and nothing was stored: ' + shown.join('; ') + (findings.length > 10 ? '; and ' + (findings.length - 10) + ' more' : '')
      + '. Quote the value or remove the line.');
  }
  const entries = [...values];
  if (!entries.length) throw new EnvSyncError('The file holds no variables.');
  if (entries.length > maxKeys) throw new EnvSyncError('An environment holds at most ' + maxKeys + ' variables.');
  let size = 1;
  for (const [name, value] of entries) {
    if (!nameShape.test(name)) throw new EnvSyncError(name.slice(0, 40) + ': a name is up to 128 letters, digits, underscores, dots and hyphens.');
    if (value.length > maxValueLength || value.includes('\0')) throw new EnvSyncError(name + ': a value is up to ' + maxValueLength + ' characters, without a NUL character.');
    size += entryBytes(name, value);
  }
  if (size > maxEnvironmentBytes) throw new EnvSyncError('An environment holds at most 4 MiB of names and values.');
  return entries;
}

/**
 * What a push would do, by name: names the environment does not hold yet are added, names it holds are overwritten (the
 * file's value is stored; whether it differs is not looked at, because that would mean reading values), and the stored
 * names the file does not mention are left alone.
 * @param {string[]} stored
 * @param {[string, string][]} entries
 */
export function pushPlan(stored, entries) {
  const have = new Set(stored);
  const incoming = new Set(entries.map(([name]) => name));
  return {
    add: entries.map(([name]) => name).filter(name => !have.has(name)),
    overwrite: entries.map(([name]) => name).filter(name => have.has(name)),
    untouched: stored.filter(name => !incoming.has(name)).length,
  };
}

/**
 * Stores values in an environment as one save against the revision the plan was made on. A newer revision stores nothing.
 * @param {{address: string, project: string, environment: string, key: string}} where
 * @param {number} revision
 * @param {[string, string][]} entries
 * @param {typeof fetch} [request]
 * @returns {Promise<{revision: number, keys: number}>}
 */
export async function saveValues(where, revision, entries, request = fetch) {
  const response = await serverRequest(request, environmentUrl(where), {
    method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: {authorization: 'Bearer ' + where.key, 'content-type': 'application/json', 'if-match': '"' + revision + '"', accept: 'application/json'},
    body: JSON.stringify({set: Object.fromEntries(entries)}),
  });
  if (response.status === 412) {
    await response.body?.cancel();
    throw new EnvSyncError('The environment changed after the plan was made, so nothing was stored. Run push again to see the new plan.');
  }
  if ([409, 413].includes(response.status)) {
    await response.body?.cancel();
    throw new EnvSyncError('The environment cannot hold these changes: at most ' + maxKeys + ' variables and 4 MiB. Nothing was stored.');
  }
  if (!response.ok) await serverFailure(response, 'The values were not stored.');
  const body = await readJson(response, 64 * 1024);
  if (!isObject(body) || !Number.isSafeInteger(body.revision) || !Number.isSafeInteger(body.keys)) throw new EnvSyncError('The EnvSync server sent an answer this version does not read.');
  return {revision: body.revision, keys: body.keys};
}

/**
 * The live key list of a vault environment as an inventory snapshot, for doctor, guard and drift: names only, no value is
 * read. Names a contract cannot declare (dots, hyphens) never come back from the server, and any that did would make the
 * snapshot incomplete here.
 * @param {{address: string, project: string, environment: string, scope?: string}} config
 * @param {string} key
 * @param {typeof fetch} [request]
 */
export async function envsyncInventory(config, key, request = fetch) {
  const scope = config.scope === undefined ? '' : '?scope=' + encodeURIComponent(config.scope);
  const response = await serverRequest(request, environmentUrl({...config, key}, '/inventory' + scope), {
    headers: {authorization: 'Bearer ' + key, accept: 'application/json'}, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) await serverFailure(response, 'Could not read the environment\'s names.');
  const body = await readJson(response, maxResponseBytes);
  if (!isObject(body) || typeof body.scope !== 'string' || !Array.isArray(body.keys) || body.keys.some(name => typeof name !== 'string')
    || typeof body.observedAt !== 'string' || !Number.isFinite(Date.parse(body.observedAt))) throw new EnvSyncError('The EnvSync server sent an inventory this version does not read.');
  const keys = [...new Set(body.keys.filter(name => keyPattern.test(name)))].sort();
  return {scope: body.scope, observedAt: new Date(body.observedAt).toISOString(), complete: body.complete === true && keys.length === body.keys.length, keys};
}

/**
 * Searches the variable names of one project for part of a name (letters, digits and underscores, any case), with the
 * state of each in every environment. The answer is the project's variables view, which never holds a value.
 * @param {{address: string, project: string, key: string}} where
 * @param {string} name
 * @param {typeof fetch} [request]
 */
export async function searchNames({address, project, key}, name, request = fetch) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,100}$/.test(name)) throw new EnvSyncError('Search for 1 to 100 letters, digits or underscores.');
  if (!key) throw new EnvSyncError('Set ENVSYNC_ACCESS_KEY to an access key.');
  if (typeof project !== 'string' || !projectShape.test(project) || ['.', '..'].includes(project)) throw new EnvSyncError('Select a project with --project.');
  const url = serverUrl(address, '/v1/projects/' + project + '/variables');
  url.searchParams.set('name', name);
  const response = await serverRequest(request, url, {
    headers: {authorization: 'Bearer ' + key, accept: 'application/json'}, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) await serverFailure(response, 'The search failed.');
  const body = await readJson(response, maxResponseBytes);
  if (!isObject(body) || !Array.isArray(body.items) || !Array.isArray(body.environments) || !Number.isSafeInteger(body.total)) throw new EnvSyncError('The EnvSync server sent a search answer this version does not read.');
  return {
    environments: body.environments.map(String), total: body.total,
    items: body.items.map(item => ({
      key: String(item.key), state: String(item.state),
      cells: Object.fromEntries(Object.entries(item.cells ?? {}).map(([environment, cell]) => [environment, cell?.status ?? null])),
    })),
  };
}
