import assert from 'node:assert/strict';
import test from 'node:test';
import {ConfigError} from '../src/server/migrations.mjs';
import {readSettings} from '../src/server/settings.mjs';
import {requireIsolation} from '../src/server/startup.mjs';

const accounts = {ENVSYNC_ACCOUNTS: 'true', ENVSYNC_ORIGIN: 'https://envsync.example.test', ENVSYNC_TRUSTED_PROXIES: 'none'};
const vault = {...accounts, ENVSYNC_VAULT: 'true', ENVSYNC_KEYS_FILE: '/run/secrets/keys', ENVSYNC_REQUIRE_RLS: 'true'};

test('with the vault unset, nothing changes, in either mode', () => {
  assert.equal(readSettings({}).vault, false);
  assert.equal(readSettings(accounts).vault, false);
  assert.equal(readSettings({...accounts, ENVSYNC_VAULT: 'false'}).vault, false);
});

test('the vault needs accounts mode, the key file and row-level security, and each refusal names what to set', () => {
  assert.equal(readSettings(vault).vault, true);
  assert.throws(() => readSettings({ENVSYNC_VAULT: 'true'}), /ENVSYNC_VAULT needs ENVSYNC_ACCOUNTS=true/);
  assert.throws(() => readSettings({...vault, ENVSYNC_KEYS_FILE: ' '}), /Set ENVSYNC_KEYS_FILE/);
  assert.throws(() => readSettings({...vault, ENVSYNC_REQUIRE_RLS: 'false'}), /Set ENVSYNC_REQUIRE_RLS=true/);
  assert.throws(() => readSettings({...vault, ENVSYNC_VAULT: 'yes'}), /ENVSYNC_VAULT must be true or false/);
});

test('in today\'s mode a stray ENVSYNC_VAULT value is ignored with a warning, and still stops accounts mode', () => {
  const warnings = [];
  const warn = message => warnings.push(message);
  assert.equal(readSettings({ENVSYNC_VAULT: 'yes'}, warn).vault, false);
  assert.equal(readSettings({ENVSYNC_ACCOUNTS: 'false', ENVSYNC_VAULT: '1'}, warn).accounts, false);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /ENVSYNC_VAULT is ignored/);
  readSettings({ENVSYNC_VAULT: 'false'}, warn);
  assert.equal(warnings.length, 2);
  assert.throws(() => readSettings({...accounts, ENVSYNC_VAULT: 'yes'}, warn), /must be true or false/);
});

function poolFor({isolated, bypass}) {
  return {async query(/** @type {string} */ sql) {
    return {rows: [sql.includes('current_user AS role') ? {role: 'app', isolated} : {bypass}]};
  }};
}

test('a role that bypasses row-level security stops the vault with a message, and stays a plain failure without it', async () => {
  const bad = /** @type {any} */ (poolFor({isolated: true, bypass: true}));
  await assert.rejects(requireIsolation(bad, {accounts: true, vault: true}), error => error instanceof ConfigError && /bypass row-level security/.test(error.message));
  await assert.rejects(requireIsolation(bad, {accounts: true}), /bypasses row isolation/);
  await requireIsolation(/** @type {any} */ (poolFor({isolated: true, bypass: false})), {accounts: true, vault: true});
});
