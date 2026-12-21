import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';

const read = name => readFileSync(new URL('../deploy/' + name, import.meta.url), 'utf8');
const tags = [
  {tag: '!reset', identify: () => false, resolve: () => null},
  {tag: '!reset', collection: 'seq', identify: () => false, resolve: () => []},
];
const overlay = parse(read('compose.accounts.yaml'), {customTags: tags}).services;
const base = parse(read('compose.yaml')).services;

test('the overlay runs the server as a restricted role with accounts and row isolation required', () => {
  const env = overlay.app.environment;
  assert.equal(env.ENVSYNC_ACCOUNTS, 'true');
  assert.equal(env.ENVSYNC_REQUIRE_RLS, 'true');
  assert.match(env.DATABASE_URL, /^postgresql:\/\/envsync_runtime:/);
  assert.match(env.ENVSYNC_ORIGIN, /:\?set ENVSYNC_ORIGIN/, 'the origin has no default');
  assert.match(env.ENVSYNC_TRUSTED_PROXIES, /:\?set ENVSYNC_TRUSTED_PROXIES/, 'the proxy list has no default');
  assert.doesNotMatch(env.DATABASE_URL, /POSTGRES_PASSWORD|envsync:/, 'the server never holds the owner password');
});

test('migrate runs as the owner, grants the runtime role including the account tables, and waits for the role', () => {
  const migrate = overlay.migrate;
  assert.match(migrate.environment.DATABASE_URL, /^postgresql:\/\/envsync:/);
  assert.equal(migrate.environment.ENVSYNC_RUNTIME_ROLE, 'envsync_runtime');
  assert.equal(migrate.environment.ENVSYNC_ACCOUNTS, 'true');
  assert.equal(migrate.depends_on.role.condition, 'service_completed_successfully');
  assert.equal(migrate.depends_on.db.condition, 'service_healthy');
  assert.equal(base.app.depends_on.migrate.condition, 'service_completed_successfully', 'the app still waits for migrate');
});

test('the role script creates a login role that cannot own, escalate or bypass row policies', () => {
  const sql = read('accounts-role.sql');
  assert.match(sql, /CREATE ROLE envsync_runtime LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS/);
  assert.match(sql, /ALTER ROLE envsync_runtime LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS/);
  assert.match(sql, /:'password'/, 'the password is passed as a quoted psql variable, never pasted into the text');
  assert.ok(overlay.role.command.includes('ON_ERROR_STOP=1'));
  assert.ok(overlay.role.command.some(part => part.startsWith('password=')));
});

test('the key file is optional in both deployments, so a server without one still starts', () => {
  assert.equal(overlay.app.environment.ENVSYNC_KEYS_FILE, '${ENVSYNC_KEYS_FILE:-}');
  const job = parse(read('kubernetes/deployment.yaml')).spec.template.spec.containers[0].env;
  assert.equal(job.find(/** @type {any} */ entry => entry.name === 'ENVSYNC_KEYS_FILE')?.value, '');
});

test('the vault overlay turns the vault on for the server and migrate, with the key file as a secret that has no default', () => {
  const vault = parse(read('compose.vault.yaml'));
  assert.equal(vault.services.app.environment.ENVSYNC_VAULT, 'true');
  assert.equal(vault.services.migrate.environment.ENVSYNC_VAULT, 'true');
  assert.equal(vault.services.app.environment.ENVSYNC_KEYS_FILE, '/run/secrets/envsync_keys');
  assert.match(vault.secrets.envsync_keys.file, /:\?set ENVSYNC_KEYS_PATH/);
  for (const name of ['deployment.yaml', 'migrate.yaml']) {
    const env = parse(read('kubernetes/' + name)).spec.template.spec.containers[0].env;
    assert.equal(env.find(/** @type {any} */ entry => entry.name === 'ENVSYNC_VAULT')?.value, '', name + ' leaves the vault off until chosen');
  }
});
