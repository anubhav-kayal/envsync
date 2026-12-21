import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';

export const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));
export const accessKey = 'esk1_' + 'k'.repeat(43);

/**
 * A stand-in for an EnvSync server with the vault on, on a loopback port, holding one environment (billing/production)
 * in memory. It answers only to its access key and records each request. Synthetic data only.
 * @param {{values?: Record<string, string>, revision?: number, variables?: unknown}} [start]
 */
export async function startStub({values = {}, revision = 1, variables = {items: [], total: 0, environments: []}} = {}) {
  const state = {revision, values: new Map(Object.entries(values))};
  /** @type {{method: string | undefined, path: string, ifMatch: string | undefined, body: any}[]} */
  const requests = [];
  const root = '/v1/projects/billing/environments/production';
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    requests.push({method: request.method, path: url.pathname + url.search, ifMatch: request.headers['if-match'], body});
    const send = (status, payload, headers = {}) => {
      response.writeHead(status, {'content-type': 'application/json', ...headers});
      response.end(JSON.stringify(payload));
    };
    if (request.headers.authorization !== 'Bearer ' + accessKey) return send(401, {title: 'Unauthorized', status: 401});
    const format = url.searchParams.get('format');
    if (url.pathname === root + '/values' && request.method === 'GET') {
      if (format === 'names') return send(200, {revision: state.revision, names: [...state.values.keys()].map(name => ({name, portable: /^[A-Za-z_]\w*$/.test(name), updatedAt: '2026-01-01T00:00:00.000000Z'}))});
      return send(200, {revision: state.revision, values: Object.fromEntries(state.values)});
    }
    if (url.pathname === root + '/values' && request.method === 'PATCH') {
      if (request.headers['if-match'] !== '"' + state.revision + '"') return send(412, {title: 'This environment changed since you read it', status: 412});
      for (const [name, value] of Object.entries(body.set ?? {})) state.values.set(name, value);
      state.revision++;
      return send(200, {revision: state.revision, keys: state.values.size, size: 0});
    }
    if (url.pathname === root + '/inventory') {
      return send(200, {scope: url.searchParams.get('scope') ?? 'production', observedAt: '2026-01-01T00:00:00.000Z', complete: true, keys: [...state.values.keys()].filter(name => /^[A-Za-z_]\w*$/.test(name)).sort()});
    }
    if (url.pathname === '/v1/projects/billing/variables') return send(200, variables);
    return send(404, {title: 'Resource not found', status: 404});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const {port} = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    address: 'http://127.0.0.1:' + port, state, requests,
    close: () => new Promise(resolve => { server.close(() => resolve(undefined)); server.closeAllConnections(); }),
  };
}

/**
 * Runs the CLI as its own process, so the server in this process stays free to answer.
 * @param {string[]} args
 * @param {{env?: Record<string, string>, cwd?: string, input?: string}} [options]
 * @returns {Promise<{status: number | null, stdout: string, stderr: string}>}
 */
export function runCli(args, {env = {}, cwd, input} = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [cli, ...args], {cwd, env: {PATH: process.env.PATH ?? '', ...env}});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.end(input ?? '');
    child.on('close', status => resolve({status, stdout, stderr}));
  });
}
