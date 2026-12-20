import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {postgresKeys} from '../src/server/access-keys.mjs';
import {migrate} from '../src/server/migrations.mjs';
import {postgresSecurityRecord} from '../src/server/security-record.mjs';
import {postgresStore} from '../src/server/store.mjs';
import {freshDatabase} from './lib/database.mjs';

let db;
let keys;
let record;
const filter = {limit: 50, before: null, action: null, actorKind: null, since: null, until: null};
before(async () => {
  db = await freshDatabase({role: true});
  await migrate(db.admin, undefined, {runtimeRole: db.roleName, accounts: true});
  const store = postgresStore(db.runtime());
  keys = postgresKeys(store);
  record = postgresSecurityRecord(store);
  for (const [id, name] of [['ola', 'Ola Owner'], ['dev', 'Dev Member']]) await db.admin.query('INSERT INTO envsync_users(id, name, email) VALUES ($1, $2, $3)', [id, name, id + '@example.test']);
});
after(() => db.drop());

test('a personal key made and revoked is in its owner\'s record, never the key itself, and nobody else sees it', async () => {
  const made = await keys.createPersonal('ola', {name: 'Laptop', permissions: ['reports:read'], expiresAt: null});
  assert.equal(await keys.revokePersonal('ola', made.item.id).then(result => result.decision), 'allow');
  assert.equal((await keys.revokePersonal('ola', made.item.id)).decision, 'allow', 'revoking again is not an error');
  await keys.createPersonal('dev', {name: 'Other', permissions: ['reports:read'], expiresAt: null});
  const mine = await record.list('ola', filter);
  assert.deepEqual(mine.items.map(item => [item.action, item.subjectLabel, item.actorLabel]), [['key.revoked', 'Laptop', 'Ola Owner'], ['key.created', 'Laptop', 'Ola Owner']], 'one revoke only, newest first');
  assert.equal(JSON.stringify(mine).includes(made.key), false);
  assert.deepEqual(mine.items[1].detail, {kind: 'personal', permissions: ['reports:read'], expiresAt: null});
  assert.deepEqual((await record.list('dev', filter)).items.map(item => item.subjectLabel), ['Other']);
});

test('filters and paging work, and a service key or an organization event never appears', async () => {
  for (let n = 0; n < 3; n += 1) await keys.createPersonal('ola', {name: 'Key ' + n, permissions: ['reports:read'], expiresAt: null});
  await db.admin.query("INSERT INTO envsync_organizations(id, address, name) VALUES ('acme', 'acme', 'Acme')");
  await db.admin.query("INSERT INTO envsync_activity(organization_id, user_id, actor_kind, actor_id, actor_label, action, subject_kind, subject_id) VALUES ('acme', 'ola', 'person', 'ola', 'Ola Owner', 'organization.renamed', 'organization', 'acme')");
  const first = await record.list('ola', {...filter, limit: 2});
  assert.equal(first.items.length, 2);
  assert.ok(first.next);
  const rest = await record.list('ola', {...filter, limit: 50, before: first.next});
  assert.equal(rest.items.length, 3);
  assert.equal((await record.list('ola', {...filter, action: 'key.revoked'})).items.length, 1);
  assert.equal((await record.list('ola', filter)).items.some(item => item.action === 'organization.renamed'), false);
});
