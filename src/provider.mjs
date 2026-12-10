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

export async function openBaoInventory(config, token, request = fetch) {
  const {address, mount, prefix, scope} = config;
  if (!token || !segmentPattern.test(mount ?? '') || !segmentPattern.test(scope ?? '')
    || typeof prefix !== 'string' || prefix.split('/').some(segment =>
      !segmentPattern.test(segment) || segment === '.' || segment === '..')
    || mount === '.' || mount === '..') throw new Error('Invalid provider configuration.');

  const url = providerUrl(address, '/v1/' + mount + '/metadata/' + prefix);
  url.searchParams.set('list', 'true');
  const observationStartedAt = new Date().toISOString();
  const response = await request(url, {
    headers: {'X-Vault-Token': token, accept: 'application/json'},
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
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
