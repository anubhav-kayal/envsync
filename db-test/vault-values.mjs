import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {SealError} from '../src/server/keyring.mjs';
import {readValuesInput, sealContext} from '../src/server/values.mjs';
import {maxEnvironmentBytes} from '../src/vault-limits.mjs';
import {actor, vaultFixture} from './lib/vault-fixture.mjs';

let fixture;
before(async () => { fixture = await vaultFixture(); });
after(() => fixture.db.drop());
const save = (slug, body, expected = null) => fixture.values.save('billing', slug, readValuesInput(body), expected, actor);

test('values are stored sealed, in entry order, and bound to their row', async () => {
  const env = await fixture.make('Saving');
  const canary = 'canary-' + Math.random().toString(36).slice(2);
  const saved = await save(env.slug, {set: {DATABASE_URL: canary, 'API.KEY': 'two', 'a-b': 'three'}}, env.revision);
  assert.deepEqual({revision: saved.revision, keys: saved.keys}, {revision: env.revision + 1, keys: 3});
  const stored = await fixture.rows(env.slug);
  assert.deepEqual(stored.map(row => row.key), ['DATABASE_URL', 'API.KEY', 'a-b']);
  assert.equal(fixture.reads(stored[0]), canary);
  assert.match(stored[0].sealed, /^v1\.k1\./);
  assert.equal(stored[0].sealed.includes(canary), false);
});

test('a ciphertext moved to another row, environment or project does not open there', async () => {
  const one = await fixture.make('Moves one');
  const two = await fixture.make('Moves two');
  await save(one.slug, {set: {SECRET_ONE: 'one'}});
  await save(two.slug, {set: {SECRET_TWO: 'two'}});
  const [first] = await fixture.rows(one.slug);
  const [second] = await fixture.rows(two.slug);
  assert.equal(fixture.reads(first), 'one');
  assert.throws(() => fixture.reads(first, 'SECRET_TWO'), SealError, 'another name');
  assert.throws(() => fixture.keyring.open(first.sealed, sealContext('billing', second.environment_id, 'SECRET_ONE')), SealError, 'another environment');
  assert.throws(() => fixture.keyring.open(first.sealed, sealContext('other', first.environment_id, 'SECRET_ONE')), SealError, 'another project');
});

test('a stale revision writes nothing', async () => {
  const env = await fixture.make('Stale');
  await save(env.slug, {set: {A: '1'}}, env.revision);
  const before = await fixture.rows(env.slug);
  assert.deepEqual(await save(env.slug, {set: {A: 'changed', B: '2'}}, env.revision), {problem: 'stale', revision: env.revision + 1});
  assert.deepEqual(await fixture.rows(env.slug), before);
  assert.deepEqual(await save('nowhere', {set: {A: '1'}}, 1), {problem: 'missing'});
});

test('a rename keeps the value and its place, and the value is bound to the new name', async () => {
  const env = await fixture.make('Renaming');
  await save(env.slug, {set: {FIRST: 'one', OLD_NAME: 'kept', LAST: 'three'}});
  await save(env.slug, {rename: {OLD_NAME: 'NEW_NAME'}});
  const stored = await fixture.rows(env.slug);
  assert.deepEqual(stored.map(row => row.key), ['FIRST', 'NEW_NAME', 'LAST']);
  assert.equal(fixture.reads(stored[1]), 'kept');
  assert.throws(() => fixture.reads(stored[1], 'OLD_NAME'), SealError);
  assert.deepEqual(await save(env.slug, {rename: {NOPE: 'X'}}), {problem: 'key_missing'});
  assert.deepEqual(await save(env.slug, {rename: {FIRST: 'LAST'}}), {problem: 'name_taken'});
  assert.equal((await save(env.slug, {remove: ['FIRST', 'NOT_THERE']})).keys, 2);
});

test('several saves cannot exceed the environment size limit', async () => {
  const env = await fixture.make('Big');
  const batch = (prefix, count) => ({set: Object.fromEntries(Array.from({length: count}, (_, index) => [prefix + index, 'v'.repeat(32000)]))});
  for (let part = 0; part < 4; part++) assert.equal((await save(env.slug, batch('FILL' + part + '_', 25))).keys, 25 * (part + 1));
  const results = await Promise.all(Array.from({length: 6}, (_, index) => save(env.slug, batch('RACE' + index + '_', 20))));
  assert.equal(results.filter(result => !('problem' in result)).length, 1, 'only one of the parallel saves fits');
  assert.deepEqual(results.filter(result => 'problem' in result).map(result => result.problem), Array(5).fill('too_large'));
  const {rows: [{total}]} = await fixture.db.admin.query('SELECT sum(size)::int AS total FROM envsync_values v JOIN envsync_environments e ON e.id = v.environment_id WHERE e.slug = $1', [env.slug]);
  assert.ok(total < maxEnvironmentBytes);
});
