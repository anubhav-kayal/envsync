import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('Guard checks immutable base and head commits against inventory', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-test-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, '.git'));
  const git = (...args) => execFileSync('git', args, {cwd: root}).toString().trim();
  const put = (file, content) => writeFileSync(join(root, file), content);
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const commit = message => {
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  put('envsync.json', JSON.stringify({
    targets: [{component: 'service', environment: 'production', root: '.', scope: 'prod', schema: 'schema.json'}],
  }));
  put('schema.json', JSON.stringify({type: 'object', properties: {}}));
  put('envsync.policy.json', JSON.stringify({
    mode: 'blocking', requireFreshInventory: true,
  }));
  const base = commit('base');
  put('schema.json', JSON.stringify({type: 'object', properties: {TOKEN: {type: 'string'}}, required: ['TOKEN']}));
  put('index.js', 'const token = process.env.TOKEN;');
  put('envsync.policy.json', JSON.stringify({mode: 'advisory'}));
  const head = commit('head');
  put('index.js', 'const token = process.env.UNRELATED;');
  put('inventory.json', JSON.stringify({scope: 'prod', complete: true, keys: [], observedAt: new Date().toISOString()}));

  const result = spawnSync(process.execPath, [
    cli, 'guard', '--base', base, '--head', head, '--inventory', 'inventory.json', '--block', '--json',
  ], {cwd: root, encoding: 'utf8'});
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.findings.map(finding => finding.rule), ['missing-required']);
  assert.equal(report.findings[0].evidence[0].file, 'index.js');
  assert.equal(report.findings[0].evidence[0].key, 'TOKEN');
  assert.equal(result.stdout.includes('UNRELATED'), false);

  const protectedPolicy = spawnSync(process.execPath, [
    cli, 'guard', '--base', base, '--head', head, '--policy', 'envsync.policy.json', '--json',
  ], {cwd: root, encoding: 'utf8'});
  assert.equal(protectedPolicy.status, 1);
  const protectedReport = JSON.parse(protectedPolicy.stdout);
  assert.equal(protectedReport.checks[0].status, 'unknown');
  assert.deepEqual(protectedReport.findings.map(finding => finding.rule), ['required-inventory-unknown']);
});

test('malformed input returns a safe CLI error', () => {
  const result = spawnSync(process.execPath, [cli, 'trace', '--unknown=synthetic-secret'], {encoding: 'utf8'});
  assert.equal(result.status, 2);
  assert.equal(result.stderr.includes('synthetic-secret'), false);
});

test('run validates stdin and passes only explicit configuration to the child', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-run-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  writeFileSync(join(root, 'envsync.json'), JSON.stringify({targets: [
    {component: 'app', environment: 'test', root: '.', scope: 'test', schema: 'env.schema.json'},
  ]}));
  writeFileSync(join(root, 'env.schema.json'), JSON.stringify({
    type: 'object', required: ['APPLICATION_KEY'], properties: {APPLICATION_KEY: {type: 'string', minLength: 4}},
  }));
  const invoke = contents => spawnSync(process.execPath, [
    cli, 'run', '--component', 'app', '--environment', 'test', '--dotenv', '-', '--',
    process.execPath, '-e',
    'process.exit(process.env.APPLICATION_KEY === "expected" && !process.env.PARENT_KEY ? 23 : 42)',
  ], {
    cwd: root, input: contents, encoding: 'utf8',
    env: {...process.env, PARENT_KEY: 'canary'},
  });
  const result = invoke('APPLICATION_KEY=expected');
  assert.equal(result.status, 23, result.stderr);
  assert.equal(result.stdout, '');
  const invalid = invoke('APPLICATION_KEY=x');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /invalid-value/);
  const oversized = invoke('APPLICATION_KEY=' + 'a'.repeat(1024 * 1024));
  assert.equal(oversized.status, 2);
});

test('help works outside a project and explains command flags', () => {
  const help = spawnSync(process.execPath, [cli, 'doctor', '--help'], {encoding: 'utf8'});
  assert.equal(help.status, 0);
  assert.match(help.stdout, /envsync doctor/);
  assert.match(help.stdout, /--inventory FILE/);
});

test('Doctor discovers references before setup and init preserves existing files', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-setup-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  writeFileSync(join(root, 'index.ts'), 'const port = process.env.PORT;');
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd: root, encoding: 'utf8'});
  const discovered = invoke('doctor', '--json');
  assert.equal(discovered.status, 0);
  assert.equal(JSON.parse(discovered.stdout).references[0].key, 'PORT');
  assert.match(discovered.stderr, /envsync init/);
  assert.equal(invoke('init').status, 0);
  assert.equal(invoke('init').status, 2);
  assert.deepEqual(JSON.parse(invoke('doctor', '--json').stdout).findings, []);
});

test('Guard and schema diff report a stricter contract from immutable revisions', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-contract-diff-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe']}).toString().trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const put = (name, contents) => writeFileSync(join(root, name), JSON.stringify(contents));
  put('envsync.json', {targets: [
    {component: 'app', environment: 'test', root: '.', scope: 'test', schema: 'schema.json'},
  ]});
  const configure = maximum => {
    put('schema.json', {type: 'object', properties: {PORT: {type: 'integer', maximum}}});
    git('add', '.');
    git('commit', '-qm', 'Set bound ' + maximum);
    return git('rev-parse', 'HEAD');
  };
  const base = configure(9000);
  const head = configure(8000);
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args, '--json'], {cwd: root, encoding: 'utf8'});
  const review = invoke('guard', '--base', base, '--head', head, '--block');
  assert.equal(review.status, 1, review.stderr);
  assert.deepEqual(JSON.parse(review.stdout).findings[0].changes, ['maximum']);
  const diff = invoke('diff', '--base-ref', base, '--head-ref', head, '--component', 'app', '--environment', 'test');
  assert.equal(diff.status, 0, diff.stderr);
  assert.deepEqual(JSON.parse(diff.stdout).checks, [{key: 'PORT', status: 'changed', changes: ['maximum']}]);
});

test('CLI inventory diff honors approved drift and keeps normal differences visible', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-drift-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const put = (name, content) => writeFileSync(join(root, name), JSON.stringify(content));
  const observedAt = new Date().toISOString();
  put('from.json', {scope: 'staging', observedAt, complete: true, keys: ['EXPERIMENT', 'SECOND']});
  put('to.json', {scope: 'production', observedAt, complete: true, keys: []});
  put('exceptions.json', {exceptions: [{
    key: 'EXPERIMENT', presentIn: 'staging', absentIn: 'production', owner: 'billing',
    reason: 'test-fixture-canary',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  }]});
  const result = spawnSync(process.execPath, [
    cli, 'diff', '--from', 'from.json', '--to', 'to.json', '--exceptions', 'exceptions.json', '--json',
  ], {cwd: root, encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).checks.map(({key, status}) => ({key, status})), [
    {key: 'EXPERIMENT', status: 'approved-difference'},
    {key: 'SECOND', status: 'absent-at-snapshot'},
  ]);
  assert(!result.stdout.includes('test-fixture-canary'));
});

test('Guard checks imported leak metadata and requires both reports when configured to block', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-leak-review-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe']}).toString().trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const put = (name, value) => writeFileSync(join(root, name), JSON.stringify(value));
  put('envsync.json', {targets: [
    {component: 'app', environment: 'test', root: '.', scope: 'test', schema: 'schema.json'},
  ]});
  put('schema.json', {type: 'object', properties: {}});
  put('policy.json', {mode: 'blocking', blockingRules: ['possible-secret-exposure']});
  git('add', '.');
  git('commit', '-qm', 'Reviewed baseline');
  const base = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'Change to review');
  const head = git('rev-parse', 'HEAD');
  const invoke = (...args) => spawnSync(process.execPath, [
    cli, 'guard', '--base', base, '--head', head, '--policy', 'policy.json', '--json', ...args,
  ], {cwd: root, encoding: 'utf8'});
  assert.equal(invoke().status, 2);
  put('base-leaks.json', []);
  put('head-leaks.json', [{
    File: 'source.js', RuleID: 'example-rule', StartLine: 3, StartColumn: 1,
    Secret: 'synthetic-payload-canary',
  }]);
  const result = invoke('--base-gitleaks', 'base-leaks.json', '--head-gitleaks', 'head-leaks.json');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).findings[0].detector, 'example-rule');
  assert(!result.stdout.includes('synthetic-payload-canary'));
});

test('access commands work outside application repositories without printing credentials', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-access-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const projects = join(root, 'projects.json');
  const oidc = join(root, 'oidc.json');
  const reader = 'r'.repeat(32);
  writeFileSync(projects, JSON.stringify([{
    id: 'billing', organization: 'example', workspace: 'platform', reader, writer: 'w'.repeat(32),
  }]));
  writeFileSync(oidc, JSON.stringify({members: {}}));
  const invoke = (...args) => spawnSync(process.execPath, [
    cli, 'access', ...args,
  ], {cwd: root, encoding: 'utf8'});
  const list = invoke('list', '--projects', projects);
  assert.equal(list.status, 0, list.stderr);
  assert(!list.stdout.includes(reader));
  assert.equal(JSON.parse(list.stdout).projects[0].workspace, 'platform');
  const options = ['--projects', projects, '--oidc', oidc, '--subject', 'fixture-user', '--project', 'billing'];
  const grant = invoke('grant', ...options, '--role', 'viewer');
  assert.equal(grant.status, 0, grant.stderr);
  assert.equal(JSON.parse(grant.stdout).reloadRequired, true);
  const revoke = invoke('revoke', ...options);
  assert.equal(revoke.status, 0, revoke.stderr);
  assert.equal(JSON.parse(revoke.stdout).status, 'revoked');
});

test('CLI explains expected failures without quoting file contents', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-errors-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  writeFileSync(join(root, 'bad.json'), '{synthetic-canary');
  const invoke = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd: root, encoding: 'utf8'});
    assert.equal(result.status, 2);
    return result.stderr;
  };
  assert.match(invoke('doctor', '--inventory', 'absent.json'), /Cannot read input file "absent.json"/);
  const malformed = invoke('doctor', '--inventory', 'bad.json');
  assert.match(malformed, /"bad.json" is not valid JSON/);
  assert.equal(malformed.includes('synthetic-canary'), false);
  assert.match(invoke('validate'), /envsync\.json/);
  assert.match(invoke('scan', '--ref', 'no-such-ref'), /Unknown Git revision/);
  assert.match(invoke('doctor', '--max-age', 'soon'), /--max-age/);
});
