import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {base32Decode, hotp, stepAt} from '../src/server/totp.mjs';

// Drives a running EnvSync with accounts and the vault on, through its public routes only, with synthetic data:
// registers a person, sets up an authenticator, makes an organization, workspace, project and environment, stores a
// value, reads it back after Verify, and checks that it appears nowhere it should not (inventory, activity, metrics).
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

await call('/auth/logout', {method: 'POST', body: {}});
assert.equal((await call(values)).status, 401, 'a signed-out caller reads nothing');
console.log('The vault stores, reads and guards a value through its routes, and the value appears nowhere it should not.');
