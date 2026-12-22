import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {openHandoff, sealHandoff} from '../src/envelope.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, stopAll, strong} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
});
after(async () => {
  await stopAll();
  await db.drop();
});

const canary = 'canary-' + 'h5r9t3b7n1';
async function person(name, options = {}) {
  const app = await boot(store, options);
  assert.equal((await app.post('/auth/register', {email: name.toLowerCase() + '@example.test', name, password: strong})).status, 201);
  return app;
}
const asJson = (app, path, body, extra = {}) => fetch(app.base + path, {method: 'POST', headers: {'content-type': 'application/json', ...extra}, body: JSON.stringify(body)});
const make = async (app, extra = {}) => {
  const sealed = await sealHandoff('DATABASE_URL=' + canary);
  const response = await app.post('/v1/handoffs', {payload: sealed.payload, lifetime: 3600, ...extra});
  return {response, sealed, item: response.status === 201 ? await response.clone().json() : null};
};

test('a signed-in person makes a handoff, anyone with the link opens it, and the server never held the key or the text', async () => {
  const ola = await person('Olahand');
  const {response, sealed, item} = await make(ola);
  assert.equal(response.status, 201);
  assert.match(item.token, /^hand-[A-Za-z0-9_-]{22}$/);
  const status = await asJson(ola, '/v1/handoffs/status', {token: item.token});
  assert.deepEqual(Object.keys(await status.json()).sort(), ['expiresAt', 'singleOpen', 'state']);
  const opened = await (await asJson({base: ola.base}, '/v1/handoffs/open', {token: item.token})).json();
  assert.equal(await openHandoff(opened.payload, sealed.key), 'DATABASE_URL=' + canary);
  const everywhere = JSON.stringify([(await db.admin.query('SELECT * FROM envsync_handoffs')).rows, (await db.admin.query('SELECT * FROM envsync_activity')).rows, item]);
  assert.equal(everywhere.includes(sealed.key) || everywhere.includes(canary), false);
});

test('creation needs a session or a key with the permission, and without an account it is off by default', async () => {
  const ben = await person('Benhand');
  const anonymous = {base: ben.base};
  const sealed = await sealHandoff('x');
  assert.equal((await asJson(anonymous, '/v1/handoffs', {payload: sealed.payload, lifetime: 600})).status, 403, 'a browser route: the origin is checked first');
  assert.equal((await asJson(anonymous, '/v1/handoffs/public', {payload: sealed.payload, lifetime: 600})).status, 404, 'off by default');
  const plain = await (await ben.post('/v1/me/keys', {name: 'No handoffs', permissions: ['reports:read']})).json();
  assert.equal((await asJson(anonymous, '/v1/handoffs', {payload: sealed.payload, lifetime: 600}, {authorization: 'Bearer ' + plain.key})).status, 401);
  const allowed = await (await ben.post('/v1/me/keys', {name: 'Handoffs', permissions: ['handoffs:write']})).json();
  const made = await asJson(anonymous, '/v1/handoffs', {payload: sealed.payload, lifetime: 600}, {authorization: 'Bearer ' + allowed.key});
  assert.equal(made.status, 201);
  const keyed = (await db.admin.query("SELECT detail FROM envsync_activity WHERE action = 'handoff.created' AND subject_id = $1", [(await made.json()).id])).rows[0].detail;
  assert.equal(keyed.key.name, 'Handoffs');
  assert.equal(JSON.stringify(keyed).includes(allowed.key), false);
  assert.equal((await (await ben.get('/v1/me/handoffs')).json()).items.length, 1);
  assert.equal((await ben.post('/v1/handoffs', {payload: sealed.payload, lifetime: 1})).status, 400, 'too short');
  assert.equal((await ben.post('/v1/handoffs', {payload: sealed.payload, lifetime: 86401})).status, 400, 'too long');
  assert.equal((await ben.post('/v1/handoffs', {payload: 'not sealed!', lifetime: 600})).status, 400);
});

test('with ENVSYNC_PUBLIC_HANDOFF a handoff can be made without an account, within a tighter limit', async () => {
  const open = await boot(store, {publicHandoff: true});
  const sealed = await sealHandoff('y');
  const send = () => asJson(open, '/v1/handoffs/public', {payload: sealed.payload, lifetime: 600, singleOpen: true});
  const first = await send();
  assert.equal(first.status, 201);
  const {token} = await first.json();
  assert.equal((await (await asJson(open, '/v1/handoffs/open', {token})).json()).payload, sealed.payload);
  assert.equal((await asJson(open, '/v1/handoffs/open', {token})).status, 410);
  let last = first;
  for (let index = 0; index < 10 && last.status === 201; index++) last = await send();
  assert.equal(last.status, 429);
  assert.match(last.headers.get('retry-after') ?? '', /^\d+$/);
});

test('expired, withdrawn, opened and unknown answer differently, and a single-open link opens once in parallel', async () => {
  const ola = await person('Olastates');
  const expired = (await make(ola)).item;
  const withdrawn = (await make(ola)).item;
  const single = (await make(ola, {singleOpen: true})).item;
  await db.admin.query("UPDATE envsync_handoffs SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  assert.equal((await ola.send('DELETE', '/v1/me/handoffs/' + withdrawn.id)).status, 200);
  const code = async token => { const response = await asJson(ola, '/v1/handoffs/open', {token}); return [response.status, (await response.json()).code]; };
  assert.deepEqual(await code(expired.token), [410, 'handoff_expired']);
  assert.deepEqual(await code(withdrawn.token), [410, 'handoff_withdrawn']);
  assert.deepEqual(await code('hand-' + 'Z'.repeat(22)), [404, 'handoff_unknown']);
  assert.deepEqual(await code('not a token'), [404, 'handoff_unknown']);
  const results = await Promise.all(Array.from({length: 10}, () => code(single.token)));
  assert.equal(results.filter(([status]) => status === 200).length, 1);
  assert.deepEqual(await code(single.token), [410, 'handoff_opened']);
});

test('only its creator can withdraw a handoff, and guessing links is limited per address', async () => {
  const ola = await person('Olacreator');
  const ben = await person('Benintruder');
  const {item} = await make(ola);
  assert.equal((await ben.send('DELETE', '/v1/me/handoffs/' + item.id)).status, 404);
  assert.equal((await (await asJson(ben, '/v1/handoffs/status', {token: item.token})).json()).state, 'ready');
  assert.equal((await ola.send('DELETE', '/v1/me/handoffs/' + item.id)).status, 200);
  assert.equal((await ola.send('DELETE', '/v1/me/handoffs/' + item.id, undefined, {origin: 'https://elsewhere.example.test'})).status, 403, 'a change needs the exact origin');
  let status = 404;
  for (let index = 0; index < 40 && status === 404; index++) status = (await asJson(ben, '/v1/handoffs/open', {token: 'hand-' + String(index).padStart(22, 'G')})).status;
  assert.equal(status, 429);
});
