import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {freshDatabase} from './lib/database.mjs';

const main = new URL('../src/server/main.mjs', import.meta.url).pathname;
const token = () => randomBytes(24).toString('base64url');
const tokens = {reader: token(), writer: token(), maintainer: token()};
const revision = 'd'.repeat(40);

let db;
let dir;
let port;
let child;

async function freePort() {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', () => resolve(undefined)));
  const {port: found} = /** @type {import('node:net').AddressInfo} */ (probe.address());
  await new Promise(resolve => probe.close(() => resolve(undefined)));
  return found;
}

/** Starts the real server as a child process and resolves once it reports it is listening. */
async function boot(proxies) {
  const env = {
    PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), DATABASE_URL: db.runtimeUrl,
    ENVSYNC_REQUIRE_RLS: 'true', ENVSYNC_PROJECTS_FILE: join(dir, 'projects.json'),
    ...(proxies === undefined ? {} : {ENVSYNC_TRUSTED_PROXIES: proxies}),
  };
  const process_ = spawn(process.execPath, [main], {env, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  process_.stdout.on('data', chunk => { output += chunk; });
  process_.stderr.on('data', chunk => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server did not start: ' + output)), 15000);
    process_.stdout.on('data', () => { if (output.includes('listening')) { clearTimeout(timer); resolve(); } });
    process_.once('exit', code => { clearTimeout(timer); reject(new Error('Server exited with ' + code + ': ' + output)); });
  });
  child = process_;
}

async function stop() {
  if (!child || child.exitCode !== null) return;
  const done = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await done;
}

/** @param {string} path @param {{method?: string, bearer?: string, headers?: Record<string, string>, body?: unknown}} [options] */
const call = (path, {method = 'GET', bearer, headers = {}, body} = {}) => fetch('http://127.0.0.1:' + port + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: {...(bearer ? {authorization: 'Bearer ' + bearer} : {}), ...headers},
});

before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName});
  dir = await mkdtemp(join(tmpdir(), 'envsync-http-'));
  await writeFile(join(dir, 'projects.json'), JSON.stringify([{id: 'http-demo', ...tokens}]));
  port = await freePort();
});
after(async () => {
  await stop();
  await db?.drop();
  if (dir) await rm(dir, {recursive: true, force: true});
});

test('publications and policy edits over HTTP appear in activity with the restricted role', async () => {
  await boot('none');
  const id = randomUUID();
  const saved = await call('/v1/projects/http-demo/scans', {
    method: 'POST', bearer: tokens.writer, headers: {'idempotency-key': id, 'content-type': 'application/json'},
    body: {version: 1, revision, findings: [], checks: []},
  });
  assert.equal(saved.status, 201);
  const edit = await call('/v1/projects/http-demo/policy', {
    method: 'PATCH', bearer: tokens.maintainer,
    headers: {'if-match': '"0"', 'content-type': 'application/merge-patch+json'}, body: {mode: 'advisory'},
  });
  assert.equal(edit.status, 200, await edit.clone().text());
  const listing = await call('/v1/projects/http-demo/activity', {bearer: tokens.maintainer});
  assert.equal(listing.status, 200);
  const {items} = await listing.json();
  const byAction = Object.fromEntries(items.map(item => [item.action, item]));
  assert.equal(byAction['scan.published'].subject.id, id);
  assert.equal(byAction['scan.published'].actor.kind, 'file_credential');
  assert.equal(byAction['scan.published'].actor.id, 'writer');
  assert.equal(byAction['policy.updated'].actor.id, 'maintainer');
  assert.deepEqual(byAction['policy.updated'].detail.changed, ['mode']);
  assert.ok(!JSON.stringify(items).includes(tokens.writer), 'no credential in the activity');
  const noRead = await call('/v1/projects/http-demo/activity', {bearer: tokens.reader});
  assert.equal(noRead.status, 401, 'a reader may not list activity');
});

test('repeated bad tokens get 429 with Retry-After, a valid token still works, and the block survives a restart', async () => {
  const bad = token();
  let last;
  for (let attempt = 0; attempt < 25 && last?.status !== 429; attempt++) {
    last = await call('/v1/projects/http-demo/scans', {bearer: bad});
    assert.ok([401, 429].includes(last.status));
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  const good = await call('/v1/projects/http-demo/scans', {bearer: tokens.reader});
  assert.equal(good.status, 200, 'a valid token is never blocked by failures of another');

  await stop();
  await boot('none');
  const again = await call('/v1/projects/http-demo/scans', {bearer: bad});
  assert.equal(again.status, 429, 'the block was stored in PostgreSQL, not in memory');
  assert.ok(Number(again.headers.get('retry-after')) > 0);
  const still = await call('/v1/projects/http-demo/scans', {bearer: tokens.reader});
  assert.equal(still.status, 200);
  const {rows} = await db.admin.query('SELECT count(*)::int AS n FROM envsync_limits');
  assert.ok(rows[0].n >= 1);
});
