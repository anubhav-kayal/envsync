import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {activityItem, parseActivityQuery, publicationEvent} from './activity.mjs';
import {clientAddress} from './client-address.mjs';
import {bucketKey, memoryLimits, rules} from './limits.mjs';
import {filePrincipal, oidcPrincipal} from './principal.mjs';
import {metadataMetrics, metricRoute} from './metrics.mjs';
import {servePolicy} from './project-policy.mjs';
import {graph, safeDeployment, safeInventory, safeReport} from './report.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const limit = 1024 * 1024;
/** One client normally controls a whole IPv6 /64, so that prefix is the bucket; IPv4 and others are whole. */
function addressBucket(address) {
  if (!address.includes(':') || address.includes('.')) return address;
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
const digest = input => createHash('sha256').update(input).digest();

function problem(response, status, title, headers = {}) {
  reply(response, status, {title, status}, 'application/problem+json', headers);
}

function reply(response, status, data, contentType = 'application/json', headers = {}) {
  response.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  response.end(JSON.stringify(data));
}

async function parseBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * `limits` counts failed credentials (PostgreSQL in production, memory by default).
 * `trustedProxies` is the parsed ENVSYNC_TRUSTED_PROXIES; address limits apply only when it is set,
 * because behind a proxy that is not declared every caller would share one address.
 */
export function application({
  store, projects, oidc, metricsToken, assets = new Map(), limits = memoryLimits(), trustedProxies = undefined,
  // Without an address limit nothing bounds how many tokens a caller can invent, so those buckets stay
  // in a bounded memory store. With one, an address stops adding rows after 60 failures per window.
  credentialLimits = trustedProxies ? limits : memoryLimits(),
}) {
  if (metricsToken !== undefined && !/^[a-zA-Z0-9_-]{32,128}$/.test(metricsToken)) {
    throw new Error('Invalid metrics credential.');
  }
  const metrics = metricsToken ? metadataMetrics() : null;
  const metricsDigest = metricsToken ? digest(metricsToken) : null;
  const auth = new Map([...projects].map(([id, roles]) => [id, {
    reader: digest(roles.reader), writer: digest(roles.writer),
    maintainer: roles.maintainer ? digest(roles.maintainer) : null,
  }]));
  // Called only after a request failed to authenticate, so a valid credential is never slowed or blocked.
  async function rejectCredential(request, response, project, bearer) {
    const known = auth.has(project) ? project : '*';
    const buckets = [];
    if (bearer) buckets.push([credentialLimits, bucketKey('credential', known, bearer), rules.credential]);
    if (trustedProxies) buckets.push([limits, bucketKey('address', addressBucket(clientAddress(request, trustedProxies))), rules.address]);
    let wait = 0;
    try {
      for (const [store, key] of buckets) wait = Math.max(wait, await store.check(key));
      if (!wait) for (const [store, key, rule] of buckets) wait = Math.max(wait, await store.fail(key, rule));
    } catch {
      // A limit store outage must not turn a bad credential into a server error; the caller is still refused.
      wait = 0;
    }
    if (wait) return problem(response, 429, 'Too many failed attempts', {'retry-after': String(wait)});
    return problem(response, 401, 'Authorization required');
  }
  return createServer({requestTimeout: 10000, headersTimeout: 5000}, async (request, response) => {
    try {
      let url;
      try {
        url = new URL(request.url, 'http://localhost');
      } catch {
        // A malformed target is the client's mistake, not a server failure worth a log line.
        return problem(response, 400, 'Invalid request target');
      }
      if (metrics && url.pathname === '/metrics' && request.method === 'GET') {
        const match = /^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(request.headers.authorization ?? '');
        if (!match || !timingSafeEqual(digest(match[1]), metricsDigest)) {
          return problem(response, 401, 'Metrics authorization required');
        }
        response.writeHead(200, {
          'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        response.end(metrics.render());
        return;
      }
      if (metrics) {
        const start = performance.now();
        response.once('finish', () => metrics.observe(
          request.method, url.pathname, response.statusCode, (performance.now() - start) / 1000,
        ));
      }
      if (request.method === 'GET' && url.pathname === '/healthz') return reply(response, 200, {status: 'ok'});
      if (request.method === 'GET' && url.pathname === '/readyz') {
        try {
          await store.ready();
          return reply(response, 200, {status: 'ready'});
        } catch {
          return problem(response, 503, 'Metadata storage is unavailable');
        }
      }
      if (oidc && await oidc.route(request, response, url)) return;
      if (request.method === 'GET' && url.pathname === '/v1/auth/methods') {
        return reply(response, 200, {oidc: Boolean(oidc)});
      }
      if (request.method === 'GET' && url.pathname === '/v1/me/projects') {
        const memberships = oidc?.projects(request);
        if (!memberships) return problem(response, 401, 'Sign in to list your projects');
        return reply(response, 200, {items: memberships});
      }
      const asset = request.method === 'GET' && assets.get(url.pathname);
      if (asset) {
        response.writeHead(200, {
          'content-type': asset.type,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
        });
        response.end(asset.body);
        return;
      }
      const match = /^\/v1\/projects\/([\w.-]+)\/scans(?:\/([a-f0-9-]+)(\/graph)?)?$/.exec(url.pathname);
      const audit = /^\/v1\/projects\/([\w.-]+)\/audit-events$/.exec(url.pathname);
      const policy = /^\/v1\/projects\/([\w.-]+)\/policy$/.exec(url.pathname);
      const activity = /^\/v1\/projects\/([\w.-]+)\/activity$/.exec(url.pathname);
      const inventory = /^\/v1\/projects\/([\w.-]+)\/inventory-snapshots(?:\/([a-f0-9-]+))?$/.exec(url.pathname);
      const deployment = /^\/v1\/projects\/([\w.-]+)\/deployments$/.exec(url.pathname);
      if (!match && !audit && !policy && !activity && !inventory && !deployment) return problem(response, 404, 'Resource not found');
      const [, project, id, graphPath] = match ?? audit ?? policy ?? activity ?? inventory ?? deployment;
      const write = request.method === 'POST' && Boolean(match || inventory || deployment) && !id;
      const editPolicy = request.method === 'PATCH' && Boolean(policy);
      if (!write && !editPolicy && request.method !== 'GET') return problem(response, 405, 'Method not allowed');
      const credentials = auth.get(project);
      const token = /^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(request.headers.authorization ?? '');
      const role = write ? 'writer' : editPolicy || activity ? 'maintainer' : 'reader';
      const tokenDigest = token && digest(token[1]);
      const bearer = credentials?.[role] && tokenDigest && timingSafeEqual(tokenDigest, credentials[role]);
      const maintainerRead = policy && !editPolicy && credentials?.maintainer && tokenDigest
        && timingSafeEqual(tokenDigest, credentials.maintainer);
      const browserAccess = editPolicy ? oidc?.canEditPolicy(request, project)
        : activity ? oidc?.canViewActivity?.(request, project)
          : !write && oidc?.canRead(request, project);
      if (!bearer && !maintainerRead && !browserAccess) return await rejectCredential(request, response, project, token?.[1]);
      if (policy) {
        const principal = bearer ? filePrincipal('maintainer') : oidcPrincipal(oidc?.subject?.(request) ?? 'unknown');
        const address = trustedProxies ? clientAddress(request, trustedProxies) : null;
        return await servePolicy({request, response, project, store, reply, problem, parseBody, principal, address});
      }
      if (write) {
        const scanId = /** @type {string | undefined} */ (request.headers['idempotency-key']);
        if (!uuid.test(scanId ?? '')) return problem(response, 400, 'A UUID idempotency key is required');
        let report;
        try {
          const input = await parseBody(request);
          if (deployment) report = safeDeployment(input);
          else report = (inventory ? safeInventory : safeReport)(input);
        } catch {
          return problem(response, 400, 'Invalid metadata report');
        }
        const persist = deployment ? store.insertDeployment
          : inventory ? store.insertInventory : store.insert;
        const kind = deployment ? 'deployment' : inventory ? 'inventory' : 'scan';
        const event = publicationEvent(filePrincipal('writer'), trustedProxies ? clientAddress(request, trustedProxies) : null,
          kind, scanId, 'revision' in report && kind === 'scan' ? {revision: report.revision} : {});
        const saved = await persist(project, scanId, report, event);
        if (!saved) return problem(response, 409, 'Idempotency key already used');
        return reply(response, 201, saved);
      }
      if (deployment) return reply(response, 200, {items: await store.listDeployments(project)});
      if (inventory && !id) return reply(response, 200, {items: await store.listInventories(project)});
      if (inventory && id) {
        if (!uuid.test(id)) return problem(response, 404, 'Inventory not found');
        const snapshot = await store.getInventory(project, id);
        return snapshot ? reply(response, 200, snapshot) : problem(response, 404, 'Inventory not found');
      }
      if (activity) {
        const filter = parseActivityQuery(url.searchParams);
        if (!filter) return problem(response, 400, 'Invalid activity filter');
        const {items, next} = await store.activity(project, filter);
        return reply(response, 200, {items: items.map(activityItem), next});
      }
      if (audit) return reply(response, 200, {items: await store.audit(project)});
      if (!id) return reply(response, 200, {items: await store.list(project)});
      if (!uuid.test(id)) return problem(response, 404, 'Scan not found');
      const report = await store.get(project, id);
      if (!report) return problem(response, 404, 'Scan not found');
      return reply(response, 200, graphPath ? graph(report, url.searchParams.get('key') ?? '') : report);
    } catch {
      // Only a request id and the grouped route are logged, never the error, URL or credentials.
      const requestId = randomUUID();
      let route = 'other';
      try {
        route = metricRoute(new URL(request.url, 'http://localhost').pathname);
      } catch {}
      console.error('EnvSync request failed. id=' + requestId + ' route=' + route);
      if (!response.headersSent) {
        reply(response, 500, {title: 'Request failed', status: 500}, 'application/problem+json', {'x-request-id': requestId});
      } else response.end();
    }
  });
}
