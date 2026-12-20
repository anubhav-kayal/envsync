import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {AddressInUse, OwnedLimit, ownedLimit, postgresOrganizations} from '../src/server/organizations.mjs';
import {postgresMembers} from '../src/server/org-members.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let store;
let orgs;
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  store = postgresStore(db.runtime());
  orgs = postgresOrganizations(store);
  for (const [id, name] of [['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat'], ['dan', 'Dan']]) {
    await db.admin.query('INSERT INTO envsync_users(id, name) VALUES ($1, $2)', [id, name]);
  }
});
after(() => db.drop());

const activity = organization => db.admin.query('SELECT action, actor_kind, actor_id, actor_label, user_id, subject_label, detail FROM envsync_activity WHERE organization_id = $1 ORDER BY id', [organization]);

test('creating an organization makes the person its owner and records it', async () => {
  const made = await orgs.create('ann', {name: 'Acme Payments', address: 'acme'}, '203.0.113.9');
  assert.equal(made.role, 'owner');
  assert.deepEqual((await orgs.list('ann')).map(item => [item.address, item.role]), [['acme', 'owner']]);
  assert.deepEqual(await orgs.list('bob'), [], 'another person sees nothing');
  assert.equal(await orgs.get('bob', made.id), null, 'and cannot open it by id');
  const {rows} = await activity(made.id);
  assert.deepEqual(rows.map(row => row.action), ['organization.created']);
  assert.equal(rows[0].actor_label, 'Ann');
  assert.equal(rows[0].user_id, 'ann');
  assert.deepEqual(rows[0].detail, {address: 'acme'});
  const {rows: [stored]} = await db.admin.query('SELECT address FROM envsync_activity WHERE organization_id = $1', [made.id]);
  assert.equal(stored.address, '203.0.113.9');
});

test('an address belongs to one organization, whoever asks and however they race', async () => {
  await assert.rejects(orgs.create('bob', {name: 'Other', address: 'acme'}), AddressInUse);
  const results = await Promise.allSettled([1, 2, 3, 4].map(n => orgs.create('bob', {name: 'Race ' + n, address: 'race'})));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(results.filter(result => result.status === 'rejected').every(result => result.reason instanceof AddressInUse));
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM envsync_organizations WHERE address = 'race'")).rows[0].n, 1);
});

test('a person can own only so many organizations', async () => {
  for (let n = 0; n < ownedLimit; n++) await orgs.create('cat', {name: 'Cat ' + n, address: 'cat-' + n});
  await assert.rejects(orgs.create('cat', {name: 'One too many', address: 'cat-more'}), OwnedLimit);
  assert.equal((await orgs.list('cat')).length, ownedLimit);
});

test('administrators rename, only the owner changes the address, and the rest are told no or find nothing', async () => {
  const {id} = await orgs.create('dan', {name: 'Dan Co', address: 'dan-co'});
  const sql = (text, args) => db.admin.query(text, args);
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, 'ann', 'administrator'), ($1, 'bob', 'member')", [id]);
  assert.deepEqual(await orgs.update('ann', id, {name: 'Dan Company'}, null), {decision: 'allow'});
  assert.equal((await orgs.get('dan', id)).name, 'Dan Company');
  assert.deepEqual(await orgs.update('ann', id, {address: 'taken-by-admin'}), {decision: 'forbid'});
  assert.deepEqual(await orgs.update('ann', id, {name: 'Fine', address: 'also-no'}), {decision: 'forbid'}, 'one forbidden field stops the whole change');
  assert.equal((await orgs.get('dan', id)).name, 'Dan Company');
  assert.deepEqual(await orgs.update('bob', id, {name: 'Nope'}), {decision: 'forbid'});
  assert.deepEqual(await orgs.update('cat', id, {name: 'Nope'}), {decision: 'hide'}, 'a non-member cannot tell it exists');
  assert.deepEqual(await orgs.update('dan', id, {address: 'dan-company'}), {decision: 'allow'});
  await assert.rejects(orgs.update('dan', id, {address: 'acme'}), AddressInUse);
  assert.equal((await orgs.get('dan', id)).address, 'dan-company', 'a refused change leaves the old address');
  const {rows} = await activity(id);
  assert.deepEqual(rows.map(row => row.action), ['organization.created', 'organization.renamed', 'organization.address_changed']);
  assert.deepEqual(rows[2].detail, {from: 'dan-co', to: 'dan-company'});
  assert.equal(rows[1].actor_label, 'Ann');
});

test('people of one organization read each other\'s names, and nobody else\'s', async () => {
  const {id} = await orgs.get('dan', (await orgs.list('dan'))[0].id);
  const names = scope => store.within(scope, client => client.query('SELECT id FROM envsync_users ORDER BY id').then(result => result.rows.map(row => row.id)));
  assert.deepEqual(await names({'envsync.user': 'dan', 'envsync.organization': id}), ['ann', 'bob', 'dan']);
  assert.deepEqual(await names({'envsync.user': 'dan'}), ['dan']);
  assert.deepEqual(await names({'envsync.organization': id}), ['ann', 'bob', 'dan'], 'the scope is what opens them');
});

test('organization activity is open to its own scope only', async () => {
  const [{id}] = await orgs.list('dan');
  const read = scope => store.within(scope, client => client.query('SELECT 1 FROM envsync_activity').then(result => result.rowCount));
  assert.ok(await read({'envsync.organization': id}) >= 3);
  assert.equal(await read({'envsync.organization': 'nowhere'}), 0);
  assert.equal(await read({'envsync.user': 'dan'}), 0);
  await assert.rejects(store.within({'envsync.organization': id}, client => client.query("UPDATE envsync_activity SET action = 'x'")), {code: '42501'}, 'the record cannot be rewritten');
});

async function team(owner, others) {
  const {id} = await orgs.create(owner, {name: 'Team of ' + owner, address: 'team-' + owner + '-' + Math.random().toString(36).slice(2, 8)});
  for (const [user, role] of others) await db.admin.query('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [id, user, role]);
  return id;
}
const rolesIn = id => db.admin.query('SELECT user_id, role FROM envsync_members WHERE organization_id = $1 ORDER BY user_id', [id]).then(result => Object.fromEntries(result.rows.map(row => [row.user_id, row.role])));

test('the owner hands ownership to a member and becomes an administrator, with a record', async () => {
  const id = await team('dan', [['ann', 'administrator'], ['bob', 'member']]);
  assert.deepEqual(await orgs.transfer('dan', id, 'bob', '198.51.100.4'), {decision: 'allow'});
  assert.deepEqual(await rolesIn(id), {ann: 'administrator', bob: 'owner', dan: 'administrator'});
  const {rows} = await activity(id);
  assert.equal(rows.at(-1).action, 'organization.ownership_transferred');
  assert.deepEqual(rows.at(-1).detail, {from: 'dan', to: 'bob'});
});

test('only the owner transfers, only to a member, and a stranger cannot tell the organization exists', async () => {
  const id = await team('dan', [['ann', 'administrator'], ['bob', 'member']]);
  assert.deepEqual(await orgs.transfer('ann', id, 'bob'), {decision: 'forbid'});
  assert.deepEqual(await orgs.transfer('bob', id, 'bob'), {decision: 'forbid'});
  assert.deepEqual(await orgs.transfer('cat', id, 'cat'), {decision: 'hide'});
  assert.deepEqual(await orgs.transfer('dan', id, 'cat'), {problem: 'target'}, 'not a member');
  assert.deepEqual(await orgs.transfer('dan', id, 'dan'), {problem: 'target'}, 'already the owner');
  assert.deepEqual(await rolesIn(id), {ann: 'administrator', bob: 'member', dan: 'owner'});
});

test('transfers started together leave exactly one owner', async () => {
  const id = await team('dan', [['ann', 'administrator'], ['bob', 'member'], ['cat', 'member']]);
  const results = await Promise.all([orgs.transfer('dan', id, 'ann'), orgs.transfer('dan', id, 'bob'), orgs.transfer('dan', id, 'cat'), orgs.transfer('dan', id, 'ann')]);
  assert.equal(results.filter(result => result.decision === 'allow').length, 1);
  assert.ok(results.filter(result => result.decision !== 'allow').every(result => result.decision === 'forbid'));
  const now = Object.values(await rolesIn(id));
  assert.equal(now.filter(role => role === 'owner').length, 1);
});

test('a transfer racing the new owner leaving or being removed never leaves an organization without an owner', async () => {
  const members = postgresMembers(store);
  for (let round = 0; round < 12; round++) {
    const id = await team('dan', [['ann', 'administrator'], ['bob', 'member']]);
    const [moved, gone] = await Promise.all([orgs.transfer('dan', id, 'bob'), round % 2 ? members.leave('bob', id) : members.remove('ann', id, 'bob')]);
    const roles = Object.values(await rolesIn(id));
    assert.equal(roles.filter(role => role === 'owner').length, 1, 'exactly one owner, whichever won: ' + JSON.stringify([moved, gone, roles]));
    const {rows} = await db.admin.query("SELECT 1 FROM envsync_activity WHERE organization_id = $1 AND action = 'organization.ownership_transferred'", [id]);
    assert.equal(rows.length, moved.decision === 'allow' ? 1 : 0, 'a transfer is recorded only when it happened');
  }
});

test('a transfer to a member who has just gone is refused as a bad target', async () => {
  const id = await team('dan', [['bob', 'member']]);
  const held = await db.admin.connect();
  await held.query('BEGIN');
  await held.query('SELECT 1 FROM envsync_members WHERE organization_id = $1 AND user_id = $2 FOR UPDATE', [id, 'bob']);
  const pending = orgs.transfer('dan', id, 'bob');
  await new Promise(resolve => setTimeout(resolve, 300));
  await held.query('DELETE FROM envsync_members WHERE organization_id = $1 AND user_id = $2', [id, 'bob']);
  await held.query('COMMIT');
  held.release();
  assert.deepEqual(await pending, {problem: 'target'});
  assert.deepEqual(await rolesIn(id), {dan: 'owner'});
});
