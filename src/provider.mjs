import {keyPattern} from './scan.mjs';

const segmentPattern = /^[A-Za-z0-9_.-]+$/;
const maxResponse = 1024 * 1024;

function providerUrl(address, route) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('HTTPS provider address required.');
  }
  url.pathname = url.pathname.replace(/\/$/, '') + route;
  return url;
}

async function jsonBody(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponse) throw new Error('Provider response limit exceeded.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function openBaoMetadata(config, token, key) {
  const {address, mount, prefix, scope} = config;
  const validSegment = value => typeof value === 'string' && segmentPattern.test(value) && !['.', '..'].includes(value);
  if (!token || !validSegment(mount) || !validSegment(scope)
    || typeof prefix !== 'string' || !prefix.split('/').every(validSegment)
    || (key !== undefined && (typeof key !== 'string' || !keyPattern.test(key)))) {
    throw new Error('Invalid provider configuration.');
  }
  return providerUrl(address, '/v1/' + mount + '/metadata/' + prefix + (key ? '/' + key : ''));
}

function metadataRequest(token) {
  return {
    headers: {'X-Vault-Token': token, accept: 'application/json'},
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  };
}

export async function openBaoInventory(config, token, request = fetch) {
  const url = openBaoMetadata(config, token);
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
    throw new Error('Could not read provider metadata.');
  }
  const result = await jsonBody(response);
  const entries = result?.data?.keys;
  if (!Array.isArray(entries) || entries.some(key => typeof key !== 'string')) throw new Error('Invalid metadata response.');
  const keys = [...new Set(entries.filter(key => keyPattern.test(key)))].sort();
  return {scope, observedAt: observationStartedAt, complete: entries.every(key => keyPattern.test(key)), keys};
}

function isoTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

export async function openBaoVersions(config, token, key, request = fetch) {
  if (!key) throw new Error('Select a key.');
  const url = openBaoMetadata(config, token, key);
  const response = await request(url, metadataRequest(token));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Could not read version metadata.');
  }
  const {data} = await jsonBody(response);
  if (!data?.versions || Array.isArray(data.versions) || typeof data.versions !== 'object'
    || !Number.isSafeInteger(data.current_version) || data.current_version < 0) {
    throw new Error('Invalid version metadata.');
  }
  const versions = Object.entries(data.versions).map(([label, metadata]) => {
    const version = Number(label);
    const createdAt = isoTimestamp(metadata?.created_time);
    const deletedAt = isoTimestamp(metadata?.deletion_time);
    if (!/^[1-9]\d*$/.test(label) || !Number.isSafeInteger(version)
      || !createdAt || typeof metadata.destroyed !== 'boolean') {
      throw new Error('Invalid version metadata.');
    }
    return {
      version, createdAt,
      state: metadata.destroyed ? 'destroyed' : deletedAt ? 'deleted' : 'available',
      ...(deletedAt ? {deletedAt} : {}),
    };
  }).sort((a, b) => b.version - a.version);
  return {key, scope: config.scope, currentVersion: data.current_version, versions};
}

export async function publishScan({address, project, token, id, report}, request = fetch) {
  if (!token || !segmentPattern.test(project ?? '') || project === '.' || project === '..') throw new Error('Invalid publisher configuration.');
  const url = providerUrl(address, '/v1/projects/' + project + '/scans');
  const response = await request(url, {
    method: 'POST',
    redirect: 'error',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json', 'idempotency-key': id},
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(report),
  });
  await response.body?.cancel();
  if (response.status !== 201) throw new Error('Report was not accepted.');
  return {id};
}
