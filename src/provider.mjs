import {EnvSyncError} from './errors.mjs';
import {keyPattern} from './scan.mjs';

const segmentPattern = /^[A-Za-z0-9_.-]+$/;
const maxResponse = 1024 * 1024;

function providerUrl(address, route) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new EnvSyncError('HTTPS provider address required.');
  }
  url.pathname = url.pathname.replace(/\/$/, '') + route;
  return url;
}

const loopbackHost = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/;

/**
 * Address of an EnvSync server. HTTPS, or plain http on a loopback address for
 * local development. Secret providers never use this: they always need HTTPS.
 */
export function serverUrl(address, route) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new EnvSyncError('Invalid EnvSync address.');
  }
  if (url.protocol === 'http:' && loopbackHost.test(url.hostname)) {
    if (url.username || url.password || url.search || url.hash) throw new EnvSyncError('Invalid EnvSync address.');
    url.pathname = url.pathname.replace(/\/$/, '') + route;
    return url;
  }
  if (url.protocol !== 'https:') throw new EnvSyncError('HTTPS EnvSync address required, or http on a loopback address.');
  return providerUrl(address, route);
}

/** Calls an EnvSync server and names the kind of failure without echoing addresses or credentials. */
export async function serverRequest(request, url, options) {
  try {
    return await request(url, options);
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new EnvSyncError('The EnvSync server did not answer in time.');
    throw new EnvSyncError('Could not reach the EnvSync server. Check the address and that it is running.');
  }
}

/** Reads an EnvSync server's JSON answer, naming a timeout or dropped connection while the body arrives. */
async function serverJson(response) {
  try {
    return await jsonBody(response);
  } catch (error) {
    if (error instanceof EnvSyncError || error instanceof SyntaxError) throw error;
    if (error?.name === 'TimeoutError') throw new EnvSyncError('The EnvSync server did not answer in time.');
    throw new EnvSyncError('Could not reach the EnvSync server. Check the address and that it is running.');
  }
}

export async function serverFailure(response, fallback) {
  await response.body?.cancel();
  const {status} = response;
  if (status === 401) throw new EnvSyncError('The EnvSync server did not accept the credential.');
  if (status === 403) throw new EnvSyncError('The credential is not allowed to do this.');
  if (status === 404) throw new EnvSyncError('The EnvSync server does not know this project or record.');
  if (status === 429) throw new EnvSyncError('The EnvSync server is limiting requests. Try again shortly.');
  if (status >= 500) throw new EnvSyncError('The EnvSync server failed (status ' + status + '). Check its logs.');
  throw new EnvSyncError(fallback);
}

async function jsonBody(response, limit = maxResponse) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new EnvSyncError('Provider response limit exceeded.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function kvUrl(config, token, key, endpoint = 'metadata') {
  const {address, mount, prefix, scope} = config;
  const validSegment = value => typeof value === 'string' && segmentPattern.test(value) && !['.', '..'].includes(value);
  if (!token || !validSegment(mount) || !validSegment(scope)
    || typeof prefix !== 'string' || !prefix.split('/').every(validSegment)
    || (key !== undefined && (typeof key !== 'string' || !keyPattern.test(key)))) {
    throw new EnvSyncError('Invalid provider configuration.');
  }
  return providerUrl(address, '/v1/' + mount + '/' + endpoint + '/' + prefix + (key ? '/' + key : ''));
}

/** @returns {RequestInit & {headers: Record<string, string>}} */
function metadataRequest(token) {
  return {
    headers: {'X-Vault-Token': token, accept: 'application/json'},
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  };
}

export async function openBaoInventory(config, token, request = fetch) {
  const url = kvUrl(config, token);
  const {scope} = config;
  url.searchParams.set('list', 'true');
  const observationStartedAt = new Date().toISOString();
  const response = await request(url, metadataRequest(token));
  if (response.status === 404) {
    await response.body?.cancel();
    return {scope, observedAt: observationStartedAt, complete: false, keys: []};
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new EnvSyncError('Could not read provider metadata.');
  }
  const result = await jsonBody(response);
  const entries = result?.data?.keys;
  if (!Array.isArray(entries) || entries.some(key => typeof key !== 'string')) throw new EnvSyncError('Invalid metadata response.');
  const keys = [...new Set(entries.filter(key => keyPattern.test(key)))].sort();
  return {scope, observedAt: observationStartedAt, complete: entries.every(key => keyPattern.test(key)), keys};
}

function isoTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

export async function openBaoVersions(config, token, key, request = fetch) {
  if (!key) throw new EnvSyncError('Select a key.');
  const url = kvUrl(config, token, key);
  const response = await request(url, metadataRequest(token));
  if (!response.ok) {
    await response.body?.cancel();
    throw new EnvSyncError('Could not read version metadata.');
  }
  const {data} = await jsonBody(response);
  if (!data?.versions || Array.isArray(data.versions) || typeof data.versions !== 'object'
    || !Number.isSafeInteger(data.current_version) || data.current_version < 0) {
    throw new EnvSyncError('Invalid version metadata.');
  }
  const versions = Object.entries(data.versions).map(([label, metadata]) => {
    const version = Number(label);
    const createdAt = isoTimestamp(metadata?.created_time);
    const deletedAt = isoTimestamp(metadata?.deletion_time);
    if (!/^[1-9]\d*$/.test(label) || !Number.isSafeInteger(version)
      || !createdAt || typeof metadata.destroyed !== 'boolean') {
      throw new EnvSyncError('Invalid version metadata.');
    }
    return {
      version, createdAt,
      state: metadata.destroyed ? 'destroyed'
        : deletedAt && Date.parse(deletedAt) <= Date.now() ? 'deleted'
        : deletedAt ? 'scheduled' : 'available',
      ...(deletedAt ? {deletedAt} : {}),
    };
  }).sort((a, b) => b.version - a.version);
  return {key, scope: config.scope, currentVersion: data.current_version, versions};
}

function validVersion(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export async function rollbackKV(config, token, {key, version, expectedCurrent, apply}, request = fetch) {
  if (!validVersion(version) || !validVersion(expectedCurrent) || version >= expectedCurrent) {
    throw new EnvSyncError('Select a historical version and the expected current version.');
  }
  const history = await openBaoVersions(config, token, key, request);
  const candidate = history.versions.find(item => item.version === version);
  if (history.currentVersion !== expectedCurrent || !candidate || !['available', 'scheduled'].includes(candidate.state)) {
    throw new EnvSyncError('Rollback preconditions failed.');
  }
  const plan = {scope: config.scope, key, sourceVersion: version, expectedCurrent};
  if (!apply) return {...plan, status: 'planned'};

  const dataUrl = kvUrl(config, token, key, 'data');
  const versionUrl = new URL(dataUrl);
  versionUrl.searchParams.set('version', String(version));
  const previous = await request(versionUrl, metadataRequest(token));
  if (!previous.ok) {
    await previous.body?.cancel();
    throw new EnvSyncError('Could not read the selected version.');
  }
  const {data: source} = await jsonBody(previous);
  if (source?.metadata?.version !== version || source.metadata.destroyed !== false
      || !source.data || typeof source.data !== 'object' || Array.isArray(source.data)) {
    throw new EnvSyncError('Source version is unavailable.');
  }

  const response = await request(dataUrl, {
    ...metadataRequest(token), method: 'POST',
    headers: {...metadataRequest(token).headers, 'content-type': 'application/json'},
    body: JSON.stringify({options: {cas: expectedCurrent}, data: source.data}),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new EnvSyncError('Write was rejected. Check provider history before retrying.');
  }
  const {data: written} = await jsonBody(response);
  if (written?.version !== expectedCurrent + 1) {
    throw new EnvSyncError('Provider did not confirm the new version. Check history before retrying.');
  }
  return {...plan, status: 'applied', newVersion: written.version};
}

export async function publishScan({address, project, token, id, report, kind = 'scan'}, request = fetch) {
  if (!token || !segmentPattern.test(project ?? '') || project === '.' || project === '..') throw new EnvSyncError('Invalid publisher configuration.');
  const routes = {scan: 'scans', inventory: 'inventory-snapshots', deployment: 'deployments'};
  if (!Object.hasOwn(routes, kind)) throw new EnvSyncError('Invalid report kind.');
  const url = serverUrl(address, '/v1/projects/' + project + '/' + routes[kind]);
  const response = await serverRequest(request, url, {
    method: 'POST',
    redirect: 'error',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json', 'idempotency-key': id},
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(report),
  });
  if (response.status !== 201) await serverFailure(response, 'Report was not accepted.');
  await response.body?.cancel();
  return {id};
}

export async function projectPolicyRequest({address, project, token, version, patch}, request = fetch) {
  if (!token || typeof project !== 'string' || !segmentPattern.test(project)
    || project === '.' || project === '..'
    || (patch !== undefined && !/^\d+$/.test(version ?? ''))
    || (patch === undefined && version !== undefined)) throw new EnvSyncError('Invalid policy request.');
  const url = serverUrl(address, '/v1/projects/' + project + '/policy');
  const headers = {authorization: 'Bearer ' + token};
  /** @type {RequestInit} */
  const options = {headers, redirect: 'error', signal: AbortSignal.timeout(10000)};
  if (patch !== undefined) {
    headers['if-match'] = '"' + version + '"';
    headers['content-type'] = 'application/merge-patch+json';
    options.method = 'PATCH';
    options.body = JSON.stringify(patch);
  }
  const response = await serverRequest(request, url, options);
  if (!response.ok) await serverFailure(response, 'Project policy request failed.');
  return serverJson(response);
}

export async function projectInventoryRequest({address, project, token, id, kind = 'inventory'}, request = fetch) {
  if (!token || typeof project !== 'string' || !segmentPattern.test(project) || ['.', '..'].includes(project)
    || (id !== undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) {
    throw new EnvSyncError('Invalid inventory request.');
  }
  if (!['deployment', 'inventory'].includes(kind) || kind === 'deployment' && id !== undefined) {
    throw new EnvSyncError('Invalid project metadata request.');
  }
  const route = '/v1/projects/' + project + '/' + (kind === 'deployment' ? 'deployments' : 'inventory-snapshots')
    + (id ? '/' + id : '');
  const response = await serverRequest(request, serverUrl(address, route), {
    headers: {authorization: 'Bearer ' + token}, redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) await serverFailure(response, 'Could not retrieve inventory metadata.');
  return serverJson(response);
}
