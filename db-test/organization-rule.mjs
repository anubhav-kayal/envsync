import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {postgresKeys} from '../src/server/access-keys.mjs';
import {postgresDirectory} from '../src/server/directory.mjs';
import {FactorRequired, postgresFactors} from '../src/server/factors.mjs';
import {createKeyring, parseKeyFile} from '../src/server/keyring.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresMembers} from '../src/server/org-members.mjs';
import {postgresOrganizations} from '../src/server/organizations.mjs';
import {postgresPasskeys} from '../src/server/passkeys.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {softPasskey} from '../test/lib/soft-passkey.mjs';
import {freshDatabase} from './lib/database.mjs';

const origin = 'https://envsync.example.invalid';
const keyring = createKeyring(parseKeyFile({active: 'k1', keys: {k1: randomBytes(32).toString('base64')}}));
let db;
let organizations;
let members;
let keys;
let directory;
let factors;
let passkeys;
const sql = (text, args = []) => db.admin.query(text, args).then(result => result.rows);
const who = {owner: 'Ola Owner', admin: 'Ada Admin', dev: 'Dev Member', other: 'Olu Other'};

before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const store = postgresStore(db.runtime());
  passkeys = postgresPasskeys(store, {origin});
  factors = postgresFactors(store, keyring, undefined, passkeys);
  organizations = postgresOrganizations(store);
  members = postgresMembers(store);
  keys = postgresKeys(store);
  directory = postgresDirectory(store);
  for (const [id, name] of Object.entries(who)) await sql('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [id, name, id + '@example.test']);
  await sql("INSERT INTO envsync_organizations(id, address, name) VALUES ('acme', 'acme', 'Acme'), ('bolt', 'bolt', 'Bolt')");
  for (const [org, user, role] of [['acme', 'owner', 'owner'], ['acme', 'admin', 'administrator'], ['acme', 'dev', 'member'], ['bolt', 'other', 'owner'], ['bolt', 'dev', 'member']]) {
    await sql('INSERT INTO envsync_members(organization_id, user_id, role) VALUES ($1, $2, $3)', [org, user, role]);
  }
  await sql("INSERT INTO envsync_workspaces(id, organization_id, name) VALUES ('w', 'acme', 'payments')");
  await sql("INSERT INTO envsync_workspace_members(workspace_id, organization_id, user_id, role) VALUES ('w', 'acme', 'dev', 'maintainer')");
  await sql("INSERT INTO envsync_projects(id, organization_id, workspace_id, name) VALUES ('billing', 'acme', 'w', 'Billing')");
});
after(() => db.drop());

/** Gives a person a passkey, the quickest way to have a factor. */
async function addPasskey(userId) {
  const key = softPasskey({origin});
  const options = await passkeys.beginRegistration(userId, {account: userId + '@example.test'});
  assert.equal((await passkeys.finishRegistration(userId, key.register(options))).result, 'added');
  return key;
}
const rule = (user, value) => organizations.update(user, 'acme', {requireSecondFactor: value});
const required = async () => (await sql("SELECT require_second_factor AS r FROM envsync_organizations WHERE id = 'acme'"))[0].r;

test('the owner needs a factor before requiring one, and administrators and members cannot change the rule', async () => {
  assert.deepEqual(await rule('owner', true), {problem: 'owner_factor'});
  assert.equal(await required(), false);
  assert.deepEqual(await rule('admin', true), {decision: 'forbid'});
  assert.deepEqual(await rule('other', true), {decision: 'hide'});
  await addPasskey('owner');
  assert.deepEqual(await rule('owner', true), {decision: 'allow'});
  assert.equal(await required(), true);
  assert.equal((await organizations.get('dev', 'acme')).requireSecondFactor, true);
  const events = await sql("SELECT action, actor_id FROM envsync_activity WHERE organization_id = 'acme' AND action LIKE 'organization.second_factor%'");
  assert.deepEqual(events, [{action: 'organization.second_factor_required', actor_id: 'owner'}]);
});

test('the people list tells administrators who has no second factor, and a member cannot ask', async () => {
  const seen = await members.list('admin', 'acme');
  assert.deepEqual(seen.items.map(item => [item.userId, item.hasFactor]), [['owner', true], ['admin', false], ['dev', false]]);
  assert.deepEqual(await members.list('dev', 'acme'), {decision: 'forbid'});
});

test('a key fails when its owner has no factor and the organization requires one, and works once they have one', async () => {
  assert.equal(await directory.lacksRequiredFactor('dev', 'billing'), true);
  assert.equal(await directory.lacksRequiredFactor('owner', 'billing'), false);
  assert.equal(await directory.lacksRequiredFactor('other', 'billing'), false, 'a person outside the organization learns nothing about its rule');
  await addPasskey('dev');
  assert.equal(await directory.lacksRequiredFactor('dev', 'billing'), false);
});

test('a service key is made only by a person with a factor where the organization requires one', async () => {
  const input = {name: 'CI', permissions: ['reports:write'], expiresAt: null};
  assert.deepEqual(await keys.createService('admin', 'billing', input), {problem: 'factor'});
  assert.deepEqual(await sql("SELECT 1 FROM envsync_tokens WHERE kind = 'service'"), []);
  await addPasskey('admin');
  assert.equal((await keys.createService('admin', 'billing', input)).decision, 'allow');
});

test('the last factor stays while a member belongs to an organization that requires one, and another factor can go', async () => {
  const [first] = await passkeys.list('dev');
  await assert.rejects(() => passkeys.remove('dev', first.id), error => error instanceof FactorRequired && error.organizations.join() === 'Acme');
  assert.equal(await passkeys.count('dev'), 1, 'the refused removal was undone');
  assert.equal(await factors.hasFactor('dev'), true);
  await addPasskey('dev');
  assert.equal(await passkeys.remove('dev', first.id), true);
  assert.equal(await passkeys.count('dev'), 1);
});

test('leaving never needs a factor, and then the last factor can be removed', async () => {
  await sql("INSERT INTO envsync_users(id, name, email) VALUES ('late', 'Lia Late', 'late@example.test')");
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('acme', 'late', 'member')");
  assert.equal(await factors.hasFactor('late'), false, 'a member without a factor is in an organization that requires one');
  assert.deepEqual(await members.leave('late', 'acme'), {decision: 'allow'});
  assert.deepEqual(await sql("SELECT 1 FROM envsync_members WHERE user_id = 'late'"), []);
  await addPasskey('other');
  const [only] = await passkeys.list('other');
  assert.equal(await passkeys.remove('other', only.id), true, 'Bolt does not require a factor');
});

test('the authenticator is held to the same rule', async () => {
  await sql("INSERT INTO envsync_users(id, name, email, has_factor) VALUES ('tot', 'Tia Totp', 'tia@example.test', true)");
  await sql("INSERT INTO envsync_members(organization_id, user_id, role) VALUES ('acme', 'tot', 'member')");
  await sql('INSERT INTO envsync_totp(user_id, secret) VALUES ($1, $2)', ['tot', keyring.seal('x', {purpose: 'totp', scope: 'tot', name: 'secret'})]);
  await assert.rejects(() => factors.totp.remove('tot'), FactorRequired);
  assert.equal((await sql("SELECT count(*)::int AS n FROM envsync_totp WHERE user_id = 'tot'"))[0].n, 1);
});

test('the rule can be turned off by the owner, and that is recorded', async () => {
  assert.deepEqual(await rule('owner', false), {decision: 'allow'});
  assert.equal(await required(), false);
  assert.deepEqual((await sql("SELECT action FROM envsync_activity WHERE organization_id = 'acme' AND action LIKE 'organization.second_factor%' ORDER BY id")).map(row => row.action),
    ['organization.second_factor_required', 'organization.second_factor_optional']);
});
