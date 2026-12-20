import assert from 'node:assert/strict';
import test from 'node:test';
import {runRetention} from '../src/server/retention.mjs';

test('the hourly job runs cleanup and prune, and one failing does not stop the other', async () => {
  const calls = [];
  const messages = [];
  const store = {
    async cleanup() { calls.push('cleanup'); throw new Error('boom'); },
    limits: {async prune() { calls.push('prune'); }},
  };
  assert.equal(await runRetention(store, message => messages.push(message)), false);
  assert.deepEqual(calls.sort(), ['cleanup', 'prune']);
  assert.deepEqual(messages, ['EnvSync retention job failed.']);
  store.cleanup = async () => { calls.push('again'); };
  assert.equal(await runRetention(store, message => messages.push(message)), true);
  assert.equal(messages.length, 1);
});

test('the account option reaches the cleanup', async () => {
  const seen = [];
  await runRetention({cleanup: async options => { seen.push(options); }, limits: {prune: async () => {}}}, () => {}, {accounts: true});
  assert.deepEqual(seen, [{accounts: true}]);
});
