import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createAccounts, postgresPeople} from '../src/server/accounts.mjs';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {runOperator} from '../src/server/operator.mjs';
import {createPasswordHasher} from '../src/server/passwords.mjs';
import {application} from '../src/server/server.mjs';
import {postgresSessions} from '../src/server/sessions.mjs';
import {postgresStore, verifyRestrictedRole} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

const origin = 'https://envsync.example.test';
const strong = 'correct horse battery';
let db;
let store;
let server;
let base;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const runtime = db.runtime();
  await verifyRestrictedRole(runtime, {accounts: true});
  store = postgresStore(runtime);
  const trustedProxies = parseTrustedProxies('none');
  const accounts = createAccounts({
    people: postgresPeople(store), sessions: postgresSessions(store), hasher: createPasswordHasher(), limits: store.limits,
    origin, trustedProxies, signup: 'open',
  });
  server = application({projects: new Map(), store, oidc: undefined, metricsToken: undefined, accounts, limits: store.limits, trustedProxies});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
});
after(async () => {
  server?.closeAllConnections();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
  await db.drop();
});

const post = (path, body, headers = {}) => fetch(base + path, {
  method: 'POST', redirect: 'manual', headers: {origin, 'content-type': 'application/json', ...headers}, body: JSON.stringify(body),
});
const tokenOf = response => response.headers.get('set-cookie').split(';')[0].split('=')[1];

test('the restricted role can register, sign in, sign out and clean up', async () => {
  const made = await post('/auth/register', {email: 'ann@example.test', name: 'Ann', password: strong});
  assert.equal(made.status, 201);
  const hash = (await db.admin.query('SELECT password_hash FROM envsync_credentials')).rows[0].password_hash;
  assert.match(hash, /^scrypt\$32768\$8\$3\$/);
  assert.ok(!hash.includes(strong));

  assert.equal((await post('/auth/password', {email: 'ann@example.test', password: 'wrong password!'})).status, 401);
  const good = await post('/auth/password', {email: 'ann@example.test', password: strong});
  assert.equal(good.status, 200);
  const token = tokenOf(good);
  const sessions = postgresSessions(store);
  assert.ok(await sessions.find(token));
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_sessions')).rows[0].n, 2, 'one from registering, one from signing in');

  const out = await fetch(base + '/auth/logout', {method: 'POST', redirect: 'manual', headers: {origin, cookie: '__Host-envsync=' + token}});
  assert.equal(out.status, 303);
  assert.equal(await sessions.find(token), null);

  await db.admin.query("UPDATE envsync_sessions SET expires_at = now() - interval '1 minute'");
  assert.equal((await store.cleanup({accounts: true})).envsync_sessions, 1);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM envsync_sessions')).rows[0].n, 0);
});

test('sign-in failures are kept in the database as digests, and block there', async () => {
  for (let index = 0; index < 10; index++) {
    await post('/auth/password', {email: 'ann@example.test', password: 'wrong password ' + index});
  }
  const {rows} = await db.admin.query('SELECT bucket FROM envsync_limits WHERE blocked_until > now()');
  assert.ok(rows.length >= 1);
  for (const {bucket} of rows) assert.match(bucket, /^[a-f0-9]{64}$/);
  const again = await post('/auth/password', {email: 'ann@example.test', password: strong});
  assert.equal(again.status, 429);
  assert.ok(Number(again.headers.get('retry-after')) > 0);
});

test('an operator recovery code resets the password through the server and ends old sessions', async () => {
  await db.admin.query('DELETE FROM envsync_limits');
  const token = tokenOf(await post('/auth/password', {email: 'ann@example.test', password: strong}));
  const lines = [];
  await runOperator(['recover', 'ann@example.test'], db.admin, line => lines.push(line));
  const code = lines[0].match(/[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/)[0];
  assert.equal((await post('/auth/recover', {code, password: 'a brand new passphrase'})).status, 200);
  assert.equal(await postgresSessions(store).find(token), null);
  assert.equal((await post('/auth/password', {email: 'ann@example.test', password: strong})).status, 401);
  assert.equal((await post('/auth/password', {email: 'ann@example.test', password: 'a brand new passphrase'})).status, 200);
  assert.equal((await post('/auth/recover', {code, password: 'a brand new passphrase'})).status, 401, 'a code works once');
});
