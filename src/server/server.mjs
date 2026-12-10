import {createHash, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {graph, safeReport} from './report.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const limit = 1024 * 1024;
const digest = input => createHash('sha256').update(input).digest();

function problem(response, status, title) {
  reply(response, status, {title, status}, 'application/problem+json');
}

function reply(response, status, data, contentType = 'application/json') {
  response.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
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

export function application({store, projects, oidc, assets = new Map()}) {
  const auth = new Map([...projects].map(([id, roles]) => [id, {
    reader: digest(roles.reader), writer: digest(roles.writer),
  }]));
  return createServer({requestTimeout: 10000, headersTimeout: 5000}, async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (oidc && await oidc.route(request, response, url)) return;
      if (request.method === 'GET' && url.pathname === '/v1/auth/methods') {
        return reply(response, 200, {oidc: Boolean(oidc)});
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
      if (!match && !audit) return problem(response, 404, 'Resource not found');
      const [, project, id, graphPath] = match ?? audit;
      const write = request.method === 'POST' && !id && !audit;
      if (!write && request.method !== 'GET') return problem(response, 405, 'Method not allowed');
      const credentials = auth.get(project);
      const token = /^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(request.headers.authorization ?? '');
      const role = write ? 'writer' : 'reader';
      const bearer = credentials && token && timingSafeEqual(digest(token[1]), credentials[role]);
      if (!bearer && (write || !oidc?.canRead(request, project))) {
        return problem(response, 401, 'Authorization required');
      }
      if (write) {
        const scanId = request.headers['idempotency-key'];
        if (!uuid.test(scanId ?? '')) return problem(response, 400, 'A UUID idempotency key is required');
        let report;
        try {
          report = safeReport(await parseBody(request));
        } catch {
          return problem(response, 400, 'Invalid scan report');
        }
        const saved = await store.insert(project, scanId, report);
        if (!saved) return problem(response, 409, 'Idempotency key already used');
        return reply(response, 201, saved);
      }
      if (audit) return reply(response, 200, {items: await store.audit(project)});
      if (!id) return reply(response, 200, {items: await store.list(project)});
      if (!uuid.test(id)) return problem(response, 404, 'Scan not found');
      const report = await store.get(project, id);
      if (!report) return problem(response, 404, 'Scan not found');
      return reply(response, 200, graphPath ? graph(report, url.searchParams.get('key') ?? '') : report);
    } catch {
      if (!response.headersSent) problem(response, 500, 'Request failed');
      else response.end();
    }
  });
}
