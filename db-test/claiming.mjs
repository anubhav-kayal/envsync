import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {migrate} from '../src/server/migrations.mjs';
import {issueCode} from '../src/server/operator.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {boot, stopAll, strong} from './lib/accounts-server.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  const sql = (text, args = []) => db.admin.query(text, args);
  // An organization from the projects file, never claimed, and one somebody already owns.
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('seeded', 'payments', 'payments'), ('owned', 'taken', 'taken')");
  await sql("INSERT INTO envsync_users(id, name) VALUES ('boss', 'Boss')");
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('owned', 'boss', 'owner')");
});
after(async () => {
  await stopAll();
  await db.drop();
});

const setup = organizations => issueCode(db.admin, {purpose: 'setup', data: {organizations}});
const owners = address => db.admin.query(`SELECT m.user_id FROM envsync_members m JOIN envsync_organizations o ON o.id = m.organization_id
  WHERE o.address = $1 AND m.role = 'owner'`, [address]).then(result => result.rows.map(row => row.user_id));
const register = async (email, code) => {
  const app = await boot(store, {signup: 'invite'});
  const response = await app.post('/auth/register', {email, name: 'Claimant', password: strong, code});
  return {app, response};
};

test('a setup code makes its redeemer owner of the ownerless organizations it names, and creates any that are missing', async () => {
  const {app, response} = await register('first@example.test', await setup(['Payments', 'Brand New', 'Taken']));
  assert.equal(response.status, 201);
  const mine = await (await app.get('/v1/organizations')).json();
  assert.deepEqual(mine.items.map(item => item.address).sort(), ['brand-new', 'payments']);
  assert.ok(mine.items.every(item => item.role === 'owner'));
  assert.deepEqual(await owners('taken'), ['boss'], 'an organization that has an owner is never taken over');
  const {rows} = await db.admin.query("SELECT action, detail, actor_label FROM envsync_activity WHERE action = 'organization.claimed' ORDER BY id");
  assert.deepEqual(rows.map(row => row.detail.created), [false, true]);
  assert.equal(rows[0].actor_label, 'Claimant');
});

test('a code works once, so its organizations are claimed once', async () => {
  const code = await setup(['Once Only']);
  assert.equal((await register('a@example.test', code)).response.status, 201);
  assert.equal((await register('b@example.test', code)).response.status, 401);
  assert.equal((await owners('once-only')).length, 1);
});

test('two codes that name one organization leave one owner, whatever the order', async () => {
  const codes = await Promise.all([setup(['Contested']), setup(['Contested']), setup(['Contested'])]);
  const results = await Promise.all(codes.map((code, n) => register('race' + n + '@example.test', code)));
  assert.ok(results.every(({response}) => response.status === 201), 'every account is made');
  assert.equal((await owners('contested')).length, 1);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_organizations WHERE address = 'contested'")).rows[0].n, 1);
});

test('a registration that fails claims nothing and leaves the code usable', async () => {
  const code = await setup(['Left Alone']);
  await register('dup@example.test', await setup([]));
  assert.equal((await register('dup@example.test', code)).response.status, 409);
  assert.deepEqual(await owners('left-alone'), []);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_organizations WHERE address = 'left-alone'")).rows[0].n, 0);
  assert.equal((await register('fresh@example.test', code)).response.status, 201, 'the code was not spent');
  assert.equal((await owners('left-alone')).length, 1);
});
