import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {activityItem, parseActivityQuery, publicationEvent} from './activity.mjs';
import {addressBucket, clientAddress} from './client-address.mjs';
import {bucketKey, memoryLimits, rules} from './limits.mjs';
import {authorize} from './authorize.mjs';
import {filePrincipal, keyPrincipal, oidcPrincipal, personPrincipal} from './principal.mjs';
import {changeProblem} from './sessions.mjs';
import {metadataMetrics, metricRoute} from './metrics.mjs';
import {servePolicy} from './project-policy.mjs';
import {graph, safeDeployment, safeInventory, safeReport} from './report.mjs';
import {keyDigest, permittedActions} from './tokens.mjs';
import {readValues, serveEnvironments, serveInventory, serveValues} from './vault-api.mjs';
import {parseVariableQuery, projectVariables} from './variables.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const limit = 1024 * 1024;
const digest = input => createHash('sha256').update(input).digest();

function problem(response, status, title, headers = {}, code = undefined) {
  reply(response, status, code ? {title, status, code} : {title, status}, 'application/problem+json', headers);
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

async function parseBody(request, max = limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) return null;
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
  // Accounts mode only: the password routes. Without it nothing below changes.
  accounts = undefined,
  // Accounts mode only: what role a signed-in person has on a project (see postgresDirectory).
  directory = undefined,
  // Accounts mode only: the organization routes (see createOrganizationApi).
  organizations = undefined,
  // Accounts mode only: access keys (see postgresKeys). A bearer that is an access key is looked up here.
  keys = undefined,
  // The vault only: environments and stored values (see postgresEnvironments). Without it those routes do not exist.
  vault = undefined,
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
  /** Counts one request of this person or key in a named rule and says how long to wait, or 0. A limit store outage never stops anyone. */
  async function spendRule(name, principal) {
    try {
      const key = bucketKey(name, principal.kind, principal.id);
      const wait = await limits.check(key);
      // The attempt that fills the bucket is still served; the next one waits.
      if (!wait) await limits.fail(key, /** @type {Record<string, any>} */ (rules)[name]);
      return wait;
    } catch {
      return 0;
    }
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
      if (accounts && await accounts.route({request, response, url, parseBody, reply, problem})) return;
      if (organizations && await organizations.route({request, response, url, parseBody, reply, problem})) return;
      if (oidc && await oidc.route(request, response, url)) return;
      if (request.method === 'GET' && url.pathname === '/v1/auth/methods') {
        return reply(response, 200, accounts ? {oidc: Boolean(oidc), password: true, signup: accounts.signup, landing: accounts.landing} : {oidc: Boolean(oidc)});
      }
      if (request.method === 'GET' && url.pathname === '/v1/me/projects') {
        await oidc?.refresh?.(request);
        const memberships = oidc?.projects(request);
        if (!memberships) return problem(response, 401, 'Sign in to list your projects');
        return reply(response, 200, {items: memberships});
      }
      const asset = request.method === 'GET' && assets.get(url.pathname);
      if (asset) {
        response.writeHead(200, {
          'content-type': asset.type,
          // Files keep fixed names, so a browser must check for a new build before it reuses one.
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'",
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
      const variables = /^\/v1\/projects\/([\w.-]+)\/variables$/.exec(url.pathname);
      const environment = vault ? /^\/v1\/projects\/([\w.-]+)\/environments(?:\/([a-z0-9][a-z0-9-]{0,39})(\/values|\/inventory)?)?$/.exec(url.pathname) : null;
      if (!match && !audit && !policy && !activity && !inventory && !deployment && !variables && !environment) return problem(response, 404, 'Resource not found');
      const [, project, id, graphPath] = match ?? audit ?? policy ?? activity ?? inventory ?? deployment ?? variables ?? environment;
      const write = request.method === 'POST' && Boolean(match || inventory || deployment) && !id;
      const editPolicy = request.method === 'PATCH' && Boolean(policy);
      // Making an environment names none; renaming or deleting one names it.
      const valuesRoute = Boolean(environment) && graphPath === '/values';
      const inventoryRoute = Boolean(environment) && graphPath === '/inventory';
      const saveValues = valuesRoute && request.method === 'PATCH';
      const editEnvironment = Boolean(environment) && !valuesRoute && !inventoryRoute && (request.method === 'POST' ? !id : ['PATCH', 'DELETE'].includes(request.method) && Boolean(id));
      if (!write && !editPolicy && !editEnvironment && !saveValues && request.method !== 'GET') return problem(response, 405, 'Method not allowed');
      // Names need only the right to see the project; stored values need the right to read them.
      const namesOnly = valuesRoute && url.searchParams.get('format') === 'names';
      const credentials = auth.get(project);
      const token = /^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(request.headers.authorization ?? '');
      const action = write ? 'report.publish' : editPolicy ? 'policy.write' : policy ? 'policy.read'
        : saveValues ? 'values.write' : valuesRoute ? (namesOnly ? 'names.read' : 'values.read') : editEnvironment ? 'environment.write' : environment ? 'names.read' : activity ? 'project_activity.read' : 'report.read';
      const resource = {project};
      // Who is asking, in the order they are tried: a file credential, a signed-in person, an oidc.json member.
      // The first to be allowed wins; a person who cannot see the project is told what a missing one is told.
      const tokenDigest = token && digest(token[1]);
      let fileRole = null;
      if (credentials && tokenDigest) {
        for (const name of /** @type {const} */ (['reader', 'writer', 'maintainer'])) {
          if (credentials[name] && timingSafeEqual(tokenDigest, credentials[name])) fileRole = name;
        }
      }
      // A project deleted from the dashboard stays deleted, whatever its file credentials still say.
      if (fileRole && directory?.acceptsFileCredentials && !await directory.acceptsFileCredentials(project)) fileRole = null;
      // A person's session, as opposed to a key, owes a second factor before it reads stored values.
      let viaSession = false;
      let decision = fileRole ? authorize({kind: 'file_credential', role: fileRole, project}, action, resource) : 'signin';
      /** @type {import('./principal.mjs').Principal | null} */
      let principal = decision === 'allow' ? filePrincipal(/** @type {'reader' | 'writer' | 'maintainer'} */ (fileRole)) : null;
      // An access key (esk1_...) is allowed what its permissions open and its holder could do. One that is not live
      // is no different from any wrong credential below, and is counted as one.
      if (decision !== 'allow' && keys && directory && token && keyDigest(token[1])) {
        const found = await keys.find(token[1]);
        // A personal key works in an organization that requires a second factor only while its owner has one.
        if (found?.kind === 'personal' && await directory.lacksRequiredFactor(found.userId, project)) {
          return problem(response, 403, 'This organization requires a second factor, and the owner of this key has none', {}, 'factor_required');
        }
        if (found) {
          const actions = permittedActions(found.permissions);
          const caller = found.kind === 'service' ? {kind: 'key', keyKind: 'service', project: found.project, actions}
            : {kind: 'key', keyKind: 'personal', role: (await directory.roleOf(found.userId, project))?.role ?? null, actions};
          decision = authorize(/** @type {any} */ (caller), action, resource);
          if (decision === 'allow') principal = keyPrincipal(found.id, found.name);
        }
      }
      // Browsers never publish; a person's cookie is checked for origin on every change, like the account routes.
      if (decision !== 'allow' && accounts && directory && !write
        && !(request.method !== 'GET' && changeProblem(request, accounts.origin, {json: (editEnvironment || saveValues) && request.method !== 'DELETE'}))) {
        const userId = await accounts.userOf(request);
        if (userId) {
          const found = await directory.roleOf(userId, project);
          const verdict = authorize({kind: 'person', role: found?.role ?? null}, action, resource);
          decision = verdict;
          if (verdict === 'allow') {
            principal = personPrincipal(userId, found?.name);
            viaSession = true;
          }
        }
      }
      if (decision !== 'allow') {
        await oidc?.refresh?.(request);
        // oidc.json grants are decided by the provider session; the answer that fits this action becomes the role.
        const oidcRole = write || editEnvironment || saveValues || !oidc ? null
          : editPolicy ? (oidc.canEditPolicy(request, project) ? 'maintainer' : null)
            : activity ? (oidc.canViewActivity?.(request, project) ? 'maintainer' : null)
              : oidc.canRead(request, project) ? 'viewer' : null;
        if (authorize({kind: 'oidc', role: oidcRole}, action, resource) === 'allow') {
          decision = 'allow';
          principal = oidcPrincipal(oidc?.subject?.(request) ?? 'unknown');
        }
      }
      if (decision === 'hide') return problem(response, 404, 'Resource not found');
      if (decision === 'forbid') return problem(response, 403, 'You do not have permission to do this');
      if (decision !== 'allow' || !principal) {
        return await rejectCredential(request, response, project, token?.[1]);
      }
      if (policy) {
        const address = trustedProxies ? clientAddress(request, trustedProxies) : null;
        return await servePolicy({request, response, project, store, reply, problem, parseBody, principal, address});
      }
      if (environment && vault) {
        // Only what reaches the work is counted: a read of values, a save, and the making of an environment (not names, renames or deletes).
        const rule = saveValues ? 'saveValue' : valuesRoute && request.method === 'GET' && !namesOnly && !inventoryRoute ? 'readValue'
          : environment && !valuesRoute && !inventoryRoute && request.method === 'POST' ? 'createEnvironment' : null;
        const wait = rule ? await spendRule(rule, principal) : 0;
        if (wait) return problem(response, 429, 'Too many requests. Wait a while before trying again', {'retry-after': String(wait)}, 'rate_limited');
      }
      if (viaSession && action === 'values.read' && accounts) {
        const owed = await accounts.valuesProblem(request);
        if (owed) return problem(response, owed.status, owed.title, {}, owed.code);
      }
      if (environment && vault) {
        const address = trustedProxies ? clientAddress(request, trustedProxies) : null;
        if (inventoryRoute) return await serveInventory({response, project, slug: id, scope: url.searchParams.get('scope'), vault, reply, problem});
        if (valuesRoute && request.method === 'GET') return await readValues({request, response, project, slug: id, format: url.searchParams.get('format'), vault, principal, address, reply, problem});
        if (saveValues) return await serveValues({request, response, project, slug: id, vault, principal, address, reply, problem, parseBody});
        return await serveEnvironments({request, response, project, slug: id, vault, principal, address, reply, problem, parseBody});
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
        const event = publicationEvent(principal, trustedProxies ? clientAddress(request, trustedProxies) : null,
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
      if (variables) {
        const filter = parseVariableQuery(url.searchParams);
        if (!filter) return problem(response, 400, 'Invalid variables filter');
        // `scan` is the id of an older report to read the names from, in place of the newest; the inventories stay the newest.
        const scanId = url.searchParams.get('scan');
        if (scanId !== null && !uuid.test(scanId)) return problem(response, 400, 'Invalid variables filter');
        const [scan, inventories, stored] = await Promise.all([scanId === null ? store.latestScan(project) : store.scanById(project, scanId), store.latestInventories(project), vault?.environments.stored(project)]);
        if (scanId !== null && !scan) return problem(response, 404, 'Scan not found');
        return reply(response, 200, projectVariables({scan, inventories, stored, filter}));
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
