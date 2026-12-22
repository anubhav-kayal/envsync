import assert from 'node:assert/strict';
import test from 'node:test';
import {ConfigError} from '../src/server/migrations.mjs';
import {metricRoute} from '../src/server/metrics.mjs';
import {readSettings} from '../src/server/settings.mjs';
import {keyPermissions, permittedActions} from '../src/server/tokens.mjs';
import {readHandoffInput} from '../src/server/handoffs.mjs';

const accounts = {ENVSYNC_ACCOUNTS: 'true', ENVSYNC_ORIGIN: 'https://envsync.example.org', ENVSYNC_TRUSTED_PROXIES: 'none'};

test('creation without an account is off unless ENVSYNC_PUBLIC_HANDOFF is true, and today\'s mode ignores it', () => {
  assert.equal(readSettings(accounts).publicHandoff, false);
  assert.equal(readSettings({...accounts, ENVSYNC_PUBLIC_HANDOFF: ' TRUE '}).publicHandoff, true);
  assert.throws(() => readSettings({...accounts, ENVSYNC_PUBLIC_HANDOFF: 'yes'}), ConfigError);
  assert.equal(readSettings({ENVSYNC_PUBLIC_HANDOFF: 'true'}).publicHandoff, false);
});

test('handoff paths are grouped by metrics and never named, and a key permission opens exactly the create action', () => {
  for (const path of ['/v1/handoffs', '/v1/handoffs/open', '/v1/handoffs/status', '/v1/handoffs/public', '/v1/me/handoffs', '/v1/me/handoffs/abc']) assert.equal(metricRoute(path), 'handoffs', path);
  assert.ok(keyPermissions.includes('handoffs:write'));
  assert.deepEqual([...permittedActions(['handoffs:write'])], ['handoff.create']);
});

test('a create body is a sealed payload, a lifetime from 5 minutes to 24 hours and an optional single-open flag', () => {
  const payload = 'A'.repeat(60);
  assert.deepEqual(readHandoffInput({payload, lifetime: 300}), {payload, lifetime: 300, singleOpen: false});
  assert.deepEqual(readHandoffInput({payload, lifetime: 86400, singleOpen: true}), {payload, lifetime: 86400, singleOpen: true});
  for (const bad of [{payload, lifetime: 299}, {payload, lifetime: 86401}, {payload, lifetime: 300.5}, {payload, lifetime: 300, singleOpen: 'yes'}, {payload: 'plain text with spaces', lifetime: 300}, {lifetime: 300}, null]) {
    assert.ok('wrong' in readHandoffInput(bad), JSON.stringify(bad));
  }
});
