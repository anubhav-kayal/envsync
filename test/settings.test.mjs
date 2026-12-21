import assert from 'node:assert/strict';
import test from 'node:test';
import {ConfigError} from '../src/server/migrations.mjs';
import {parseOrigin, readSettings} from '../src/server/settings.mjs';

const accounts = {ENVSYNC_ACCOUNTS: 'true', ENVSYNC_ORIGIN: 'https://envsync.example.org', ENVSYNC_TRUSTED_PROXIES: 'none'};

test('without the accounts switch every account setting is ignored', () => {
  for (const env of [{}, {ENVSYNC_ACCOUNTS: ''}, {ENVSYNC_ACCOUNTS: 'false', ENVSYNC_ORIGIN: 'nonsense', ENVSYNC_SIGNUP: 'wild'}]) {
    const settings = readSettings(env);
    assert.equal(settings.accounts, false);
    assert.equal(settings.origin, undefined);
    assert.equal(settings.trustedProxies, undefined);
  }
  assert.ok(readSettings({ENVSYNC_TRUSTED_PROXIES: 'none'}).trustedProxies, 'proxies still apply to today\'s mode');
});

test('accounts mode reads the origin, proxies and sign-up policy', () => {
  const settings = readSettings(accounts);
  assert.deepEqual([settings.accounts, settings.origin, settings.signup], [true, 'https://envsync.example.org', 'invite']);
  assert.equal(settings.trustedProxies.trusts('10.0.0.1'), false);
  assert.equal(readSettings({...accounts, ENVSYNC_SIGNUP: 'OPEN', ENVSYNC_TRUSTED_PROXIES: '10.0.0.0/8'}).signup, 'open');
  assert.equal(readSettings({...accounts, ENVSYNC_TRUSTED_PROXIES: '10.0.0.0/8'}).trustedProxies.trusts('10.1.2.3'), true);
});

test('accounts mode refuses a missing or malformed setting with a message naming it', () => {
  const bad = [
    [{...accounts, ENVSYNC_ACCOUNTS: 'yes'}, /ENVSYNC_ACCOUNTS/],
    [{...accounts, ENVSYNC_ORIGIN: undefined}, /ENVSYNC_ORIGIN/],
    [{...accounts, ENVSYNC_TRUSTED_PROXIES: undefined}, /ENVSYNC_TRUSTED_PROXIES/],
    [{...accounts, ENVSYNC_TRUSTED_PROXIES: 'banana'}, /ENVSYNC_TRUSTED_PROXIES/],
    [{...accounts, ENVSYNC_SIGNUP: 'anyone'}, /ENVSYNC_SIGNUP/],
  ];
  for (const [env, message] of bad) assert.throws(() => readSettings(env), error => error instanceof ConfigError && message.test(error.message));
});

test('the origin must be https, or http on loopback, and nothing more than scheme, host and port', () => {
  assert.equal(parseOrigin('https://envsync.example.org/'), 'https://envsync.example.org');
  assert.equal(parseOrigin('https://Envsync.Example.org:8443'), 'https://envsync.example.org:8443');
  for (const ok of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'http://app.localhost']) {
    assert.equal(parseOrigin(ok), new URL(ok).origin);
  }
  for (const bad of ['http://envsync.example.org', 'http://127.example.org', 'ftp://localhost', 'https://envsync.example.org/app',
    'https://envsync.example.org?x=1', 'https://user:pw@envsync.example.org', 'https://envsync.example.org#top', 'envsync.example.org', '']) {
    assert.throws(() => parseOrigin(bad), ConfigError, bad);
  }
});

test('oidc.json and ENVSYNC_ORIGIN must name the same origin', async () => {
  const {checkOidcOrigin} = await import('../src/server/settings.mjs');
  checkOidcOrigin({origin: 'https://envsync.example.org/'}, 'https://envsync.example.org');
  for (const config of [{origin: 'https://other.example.org/'}, {origin: 'http://envsync.example.org/'}, {origin: 'https://envsync.example.org:8443/'}, {}, {origin: 'nonsense'}, null]) {
    assert.throws(() => checkOidcOrigin(config, 'https://envsync.example.org'), ConfigError, JSON.stringify(config));
  }
});

test('the product page is shown to signed-out visitors unless ENVSYNC_LANDING=false, and never in today\'s mode', () => {
  assert.equal(readSettings(accounts).landing, true);
  assert.equal(readSettings({...accounts, ENVSYNC_LANDING: 'FALSE'}).landing, false);
  assert.equal(readSettings({...accounts, ENVSYNC_LANDING: 'true'}).landing, true);
  assert.throws(() => readSettings({...accounts, ENVSYNC_LANDING: 'off'}), /ENVSYNC_LANDING/);
  assert.equal(readSettings({ENVSYNC_LANDING: 'true'}).landing, false);
});
