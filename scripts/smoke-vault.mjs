import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {base32Decode, hotp, stepAt} from '../src/server/totp.mjs';

// Drives a running EnvSync with accounts and the vault on, through its public routes only, with synthetic data:
// registers a person, sets up an authenticator, makes an organization, workspace, project and environment, stores a
// value, reads it back after Verify, and checks that it appears nowhere it should not (inventory, activity, metrics).
// It then makes an access key and drives the command line (pull, push, run --pull, search, inventory) against the same server.
//
//   ENVSYNC_SETUP_CODE=... ENVSYNC_METRICS_TOKEN=... node scripts/smoke-vault.mjs http://127.0.0.1:8080
//
// ENVSYNC_ORIGIN is the address the server was told people use (defaults to the address given). ENVSYNC_SETUP_CODE is
// needed unless sign-up is open. ENVSYNC_METRICS_TOKEN is optional and turns on the metrics check.
const [, , rawAddress] = process.argv;
if (!rawAddress) throw new Error('Usage: node scripts/smoke-vault.mjs ADDRESS');
const address = new URL(rawAddress);
if (address.protocol !== 'https:' && !(address.protocol === 'http:' && address.hostname === '127.0.0.1')) {
  throw new Error('Use HTTPS or an HTTP loopback test endpoint.');
}
const origin = process.env.ENVSYNC_ORIGIN || address.origin;
const suffix = randomBytes(4).toString('hex');
const canary = 'canary-' + randomBytes(12).toString('hex');
const jar = new Map();

async function call(path, {method = 'GET', body = undefined, headers = {}} = {}) {
  const response = await fetch(new URL(path, address), {
    method, redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: {
      cookie: [...jar].map(([name, value]) => name + '=' + value).join('; '),
      ...(method === 'GET' ? {} : {origin}),
      ...(body === undefined ? {} : {'content-type': 'application/json'}), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of response.headers.getSetCookie()) {
    const [name, ...value] = line.split(';')[0].split('=');
    if (/Max-Age=0/i.test(line) || !value.join('=')) jar.delete(name);
    else jar.set(name, value.join('='));
  }
  return response;
}
const json = async (path, options, status) => {
  const response = await call(path, options);
  assert.equal(response.status, status, (options?.method ?? 'GET') + ' ' + path + ' answered ' + response.status);
  return response.json();
};

const password = 'smoke-' + randomBytes(9).toString('hex');
await json('/auth/register', {method: 'POST', body: {email: 'owner-' + suffix + '@example.test', name: 'Ola Owner', password, ...(process.env.ENVSYNC_SETUP_CODE ? {code: process.env.ENVSYNC_SETUP_CODE} : {})}}, 201);
const begun = await json('/v1/me/factors/authenticator', {method: 'POST'}, 200);
const secret = base32Decode(begun.secret);
await json('/v1/me/factors/authenticator/confirm', {method: 'POST', body: {code: hotp(secret, stepAt(Date.now()))}}, 200);
// The step just used is spent, so Verify uses the next one, which the server accepts a step ahead.
await json('/v1/me/verify', {method: 'POST', body: {code: hotp(secret, stepAt(Date.now()) + 1)}}, 200);

const org = await json('/v1/organizations', {method: 'POST', body: {name: 'Smoke ' + suffix}}, 201);
const space = await json('/v1/organizations/' + org.id + '/workspaces', {method: 'POST', body: {name: 'Core'}}, 201);
const project = await json('/v1/workspaces/' + space.id + '/projects', {method: 'POST', body: {name: 'Billing'}}, 201);
const root = '/v1/projects/' + project.id;
const environment = await json(root + '/environments', {method: 'POST', body: {name: 'Production', targets: ['web/production']}}, 201);
const values = root + '/environments/' + environment.slug + '/values';

const saved = await call(values, {method: 'PATCH', headers: {'if-match': '"' + environment.revision + '"'}, body: {set: {DATABASE_URL: canary, 'feature.flag': 'on'}}});
assert.equal(saved.status, 200);
const counts = await saved.json();
assert.deepEqual([counts.keys, JSON.stringify(counts).includes(canary)], [2, false], 'a save answers with counts only');
const stale = await call(values, {method: 'PATCH', headers: {'if-match': '"' + environment.revision + '"'}, body: {set: {X: 'y'}}});
assert.equal(stale.status, 412, 'a stale revision writes nothing');

const read = await json(values, {}, 200);
assert.equal(read.values.DATABASE_URL, canary, 'the value reads back unchanged');
const dotenv = await (await call(values + '?format=dotenv')).text();
assert.match(dotenv, new RegExp('^DATABASE_URL=.*' + canary, 'm'));
const again = await call(values, {headers: {'if-none-match': '"' + counts.revision + '"'}});
assert.equal(again.status, 304, 'a repeat with the revision is not modified');

const inventory = await call(root + '/environments/' + environment.slug + '/inventory');
const inventoryText = await inventory.text();
assert.equal(inventory.status, 200);
assert.deepEqual(JSON.parse(inventoryText).keys, ['DATABASE_URL'], 'a name with a dot is stored and left out');
const activity = await (await call(root + '/activity')).text();
assert.match(activity, /values\.read/);
for (const [place, text] of [['inventory', inventoryText], ['activity', activity]]) assert(!text.includes(canary), 'a value is in the ' + place);
if (process.env.ENVSYNC_METRICS_TOKEN) {
  const metrics = await fetch(new URL('/metrics', address), {headers: {authorization: 'Bearer ' + process.env.ENVSYNC_METRICS_TOKEN}});
  assert.equal(metrics.status, 200);
  assert(!(await metrics.text()).includes(canary), 'a value is in the metrics');
}

// The command line, as a pipeline would use it: an access key in the environment and the server's address.
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const made = await json('/v1/me/keys', {method: 'POST', body: {name: 'smoke command line', permissions: ['reports:read', 'values:read', 'values:write'], expiresAt: null}}, 201);
const scratch = mkdtempSync(join(tmpdir(), 'envsync-smoke-'));
try {
  execFileSync('git', ['init', '-q'], {cwd: scratch});
  writeFileSync(join(scratch, 'envsync.json'), JSON.stringify({targets: [{component: 'web', environment: 'production', root: '.', scope: 'production', schema: 'env.schema.json'}]}));
  writeFileSync(join(scratch, 'env.schema.json'), JSON.stringify({type: 'object', required: ['DATABASE_URL'], properties: {DATABASE_URL: {type: 'string', minLength: 4}}}));
  const target = ['--address', address.origin, '--project', project.id];
  const envsync = (args, {input = undefined, key = made.key} = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd: scratch, encoding: 'utf8', input, env: {PATH: process.env.PATH, ENVSYNC_ACCESS_KEY: key}});
    assert(!result.stderr.includes(canary) && !result.stderr.includes(made.key), 'a command printed a secret to its error output: ' + args[0]);
    return result;
  };

  const pulled = envsync(['pull', ...target, '--environment', environment.slug]);
  assert.equal(pulled.status, 0, pulled.stderr);
  assert(pulled.stdout.includes(canary), 'pull writes the stored value');
  const file = join(scratch, 'pulled.env');
  assert.equal(envsync(['pull', ...target, '--environment', environment.slug, '--out', file]).status, 0);
  assert.equal(statSync(file).mode & 0o777, 0o600, 'a pulled file is owner-only');
  assert.equal(envsync(['pull', ...target, '--environment', environment.slug, '--out', file]).status, 2, 'pull does not overwrite');

  const incoming = join(scratch, 'incoming.env');
  writeFileSync(incoming, 'ADDED_BY_PUSH="pushed-' + canary + '"\n');
  const plan = envsync(['push', ...target, '--environment', environment.slug, '--file', incoming]);
  assert.equal(plan.status, 0, plan.stderr);
  assert(plan.stdout.includes('ADDED_BY_PUSH') && !plan.stdout.includes(canary), 'a plan names the key and never the value');
  assert(!envsync(['pull', ...target, '--environment', environment.slug]).stdout.includes('ADDED_BY_PUSH'), 'a push without --apply stores nothing');
  assert.equal(envsync(['push', ...target, '--environment', environment.slug, '--file', incoming, '--apply']).status, 0);
  assert(envsync(['pull', ...target, '--environment', environment.slug]).stdout.includes('pushed-' + canary), 'a push with --apply stores the value');

  const ran = envsync(['run', '--component', 'web', '--environment', 'production', '--pull', ...target, '--vault-environment', environment.slug, '--', process.execPath, '-e',
    'process.stdout.write(JSON.stringify({value: process.env.DATABASE_URL === process.argv[1], names: Object.keys(process.env)}))', canary]);
  assert.equal(ran.status, 0, ran.stderr);
  const child = JSON.parse(ran.stdout);
  assert.equal(child.value, true, 'the child gets the stored value');
  assert(!child.names.includes('ENVSYNC_ACCESS_KEY') && !child.names.includes('ADDED_BY_PUSH'), 'the child gets the contract keys only, and not the access key');

  const found = envsync(['search', 'database', ...target]);
  assert.equal(found.status, 0, found.stderr);
  assert(found.stdout.includes('DATABASE_URL'), 'search finds a stored name');
  const collector = join(scratch, 'collector.json');
  writeFileSync(collector, JSON.stringify({provider: 'envsync', address: address.origin, project: project.id, environment: environment.slug}));
  const snapshot = envsync(['inventory', '--config', collector]);
  assert.equal(snapshot.status, 0, snapshot.stderr);
  assert(JSON.parse(snapshot.stdout).keys.includes('DATABASE_URL') && !snapshot.stdout.includes(canary), 'the inventory lists names, not values');

  await json('/v1/me/keys/' + made.id, {method: 'DELETE'}, 200);
  assert.equal(envsync(['pull', ...target, '--environment', environment.slug]).status, 2, 'a revoked key reads nothing');
} finally {
  rmSync(scratch, {recursive: true, force: true});
}
console.log('The command line pulls, pushes, runs, searches and inventories through an access key, and no secret reached its output.');

await call('/auth/logout', {method: 'POST', body: {}});
assert.equal((await call(values)).status, 401, 'a signed-out caller reads nothing');
console.log('The vault stores, reads and guards a value through its routes, and the value appears nowhere it should not.');
