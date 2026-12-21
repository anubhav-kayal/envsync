import assert from 'node:assert/strict';
import test from 'node:test';
import {readEnvironmentInput, slugFrom} from '../src/server/environments.mjs';

test('an address is made from a name, or refused when the name has nothing to make it from', () => {
  assert.equal(slugFrom('Staging EU'), 'staging-eu');
  assert.equal(slugFrom('  --Production!! '), 'production');
  assert.equal(slugFrom('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(slugFrom('Été'), 't');
  assert.equal(slugFrom('!!!'), null);
});

test('a new environment needs a name and may name an address and targets', () => {
  assert.deepEqual(readEnvironmentInput({name: ' Dev '}, {create: true}), {name: 'Dev', slug: 'dev'});
  assert.deepEqual(readEnvironmentInput({name: 'Dev', slug: 'dev-2', targets: ['web/dev']}, {create: true}), {name: 'Dev', slug: 'dev-2', targets: ['web/dev']});
  const wrong = input => /** @type {any} */ (readEnvironmentInput(input, {create: true})).wrong;
  assert.equal(wrong({}), 'name');
  assert.equal(wrong({name: 'x'.repeat(101)}), 'name');
  assert.equal(wrong({name: '???'}), 'slug');
  assert.equal(wrong({name: 'A', slug: 'Not Ok'}), 'slug');
  assert.equal(wrong({name: 'A', targets: ['web']}), 'targets');
  assert.equal(wrong({name: 'A', targets: ['web/a', 'web/a']}), 'targets');
  assert.equal(wrong({name: 'A', targets: Array.from({length: 51}, (_, index) => 'c/e' + index)}), 'targets');
});

test('a change needs a name or targets, and the address cannot change', () => {
  assert.deepEqual(readEnvironmentInput({targets: []}, {create: false}), {targets: []});
  assert.deepEqual(readEnvironmentInput({name: 'B', slug: 'other'}, {create: false}), {name: 'B'});
  assert.equal(/** @type {any} */ (readEnvironmentInput({}, {create: false})).wrong, 'body');
  assert.equal(/** @type {any} */ (readEnvironmentInput({name: ''}, {create: false})).wrong, 'name');
});

test('the live key list is an inventory of portable names only, complete, and sorted', async () => {
  const {inventoryOf} = await import('../src/server/environments.mjs');
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.deepEqual(inventoryOf('web-production', ['ZED', 'my.dotted', 'with-hyphen', 'ALPHA', '_UNDER'], now), {
    scope: 'web-production', observedAt: '2026-12-10T12:00:00.000Z', complete: true, keys: ['ALPHA', 'ZED', '_UNDER'],
  });
});
