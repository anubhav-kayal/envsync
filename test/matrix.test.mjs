import assert from 'node:assert/strict';
import test from 'node:test';
import {buildMatrix} from '../src/server/matrix.mjs';

const now = Date.parse('2026-12-10T12:00:00Z');
const fresh = '2026-12-10T11:00:00.000Z';
const check = (target, key, status, extra = {}) => ({
  target, scope: target.replace('/', '-'), key, status, evidence: [], observedAt: fresh,
  binding: {kind: 'inventory', key}, ...extra,
});
const report = checks => ({version: 1, revision: 'a'.repeat(40), findings: [], checks});
const snapshot = (scope, keys, extra = {}) => ({scope, observedAt: fresh, complete: true, keys, ...extra});
const row = (matrix, key) => matrix.rows.find(item => item.key === key);

test('a report from an older CLI shows unknown with its reason, never present', () => {
  const old = {target: 'web/production', key: 'TOKEN', status: 'present', evidence: []};
  const matrix = buildMatrix({report: report([old]), now});
  const found = row(matrix, 'TOKEN').cells.production;
  assert.equal(found.status, 'unknown');
  assert.equal(found.targets[0].reason, 'older-cli');
  assert.equal(matrix.olderCli, true);
});

test('stale evidence is unknown, never present', () => {
  const old = check('web/production', 'TOKEN', 'present', {observedAt: '2026-12-07T00:00:00.000Z'});
  const found = row(buildMatrix({report: report([old]), now}), 'TOKEN').cells.production;
  assert.equal(found.status, 'unknown');
  assert.equal(found.targets[0].reason, 'stale-evidence');
});

test('two components in one environment can disagree, and the cell says how many', () => {
  const matrix = buildMatrix({report: report([
    check('web/production', 'TOKEN', 'present'), check('api/production', 'TOKEN', 'absent'),
  ]), now});
  assert.deepEqual(matrix.environments, ['production']);
  const found = row(matrix, 'TOKEN').cells.production;
  assert.equal(found.status, 'missing');
  assert.equal(found.summary, 'Missing in 1 of 2');
  assert.deepEqual(found.targets.map(item => [item.target, item.status]), [['web/production', 'present'], ['api/production', 'missing']]);
});

test('a mapped Compose name is checked, not the variable name', () => {
  const mapped = check('web/production', 'DATABASE_URL', 'absent', {binding: {kind: 'inventory', key: 'DB_URL', file: 'compose.yaml', service: 'web'}});
  const has = buildMatrix({report: report([mapped]), inventories: [snapshot('web-production', ['DB_URL'])], now});
  assert.equal(row(has, 'DATABASE_URL').cells.production.status, 'present');
  assert.equal(row(has, 'DATABASE_URL').cells.production.targets[0].checkedAs, 'DB_URL');
  const lacks = buildMatrix({report: report([mapped]), inventories: [snapshot('web-production', ['DATABASE_URL'])], now});
  assert.equal(row(lacks, 'DATABASE_URL').cells.production.status, 'missing');
});

test('scan and inventory disagreement shows both sources', () => {
  const scanned = check('web/production', 'TOKEN', 'absent');
  const matrix = buildMatrix({report: report([scanned]), inventories: [snapshot('web-production', ['TOKEN'], {observedAt: '2026-12-10T11:30:00.000Z'})], now});
  const found = row(matrix, 'TOKEN').cells.production;
  assert.equal(found.status, 'present');
  assert.equal(found.disagree, true);
  assert.deepEqual(found.targets[0].sources.map(item => [item.source, item.status]), [['scan', 'missing'], ['inventory', 'present']]);
  assert.equal(row(matrix, 'TOKEN').attention, true);
});

test('a name tracked in one environment only differs, and one with no check is untracked', () => {
  const matrix = buildMatrix({report: {...report([
    check('web/production', 'TOKEN', 'present'), check('web/staging', 'PORT', 'present'),
  ]), findings: [{rule: 'undeclared-reference', target: 'web/staging', key: 'EXTRA', evidence: [{file: 'a.js', line: 1, column: 2}]}]}, now});
  assert.equal(row(matrix, 'TOKEN').differs, true);
  assert.equal(row(matrix, 'TOKEN').cells.staging, null);
  assert.equal(row(matrix, 'EXTRA').state, 'untracked');
  assert.equal(row(matrix, 'EXTRA').referenceCount, 1);
  assert.equal(row(matrix, 'EXTRA').attention, true);
});

const vaultEnv = (slug, targets, names) => ({slug, targets, names});

test('the vault decides the column of a target and what a stored name is, and it wins over older evidence', () => {
  const checks = [check('web/prod', 'TOKEN', 'absent'), check('api/live', 'TOKEN', 'present')];
  const matrix = buildMatrix({report: report(checks), stored: [vaultEnv('production', ['web/prod', 'api/live'], ['TOKEN'])], now});
  assert.deepEqual(matrix.environments, ['production']);
  const found = row(matrix, 'TOKEN').cells.production;
  assert.equal(found.status, 'present');
  assert.equal(found.summary, 'Present in 2 of 2');
  const web = found.targets.find(item => item.target === 'web/prod');
  assert.deepEqual(web.sources.map(item => item.source), ['scan', 'stored']);
  assert.equal(web.disagree, true, 'the scan said missing and the vault says present');
  assert.equal(matrix.rows.length, 1);
});

test('a name the vault lacks is missing for a target that needs it, however fresh the scan', () => {
  const matrix = buildMatrix({report: report([check('web/production', 'TOKEN', 'present')]), stored: [vaultEnv('production', ['web/production'], ['OTHER'])], now});
  assert.equal(row(matrix, 'TOKEN').cells.production.status, 'missing');
});

test('a name only the vault holds is a row that nothing tracks, and needs no attention', () => {
  const matrix = buildMatrix({report: report([]), stored: [vaultEnv('staging', [], ['EXTRA'])], now});
  assert.deepEqual(matrix.environments, ['staging']);
  const found = row(matrix, 'EXTRA');
  assert.deepEqual([found.state, found.declared, found.differs, found.attention], ['untracked', false, false, false]);
  assert.deepEqual([found.cells.staging.status, found.cells.staging.summary, found.cells.staging.targets], ['present', 'Stored', []]);
});

test('a target the vault does not list keeps the half after the slash as its column', () => {
  const matrix = buildMatrix({report: report([check('web/qa', 'TOKEN', 'present')]), stored: [vaultEnv('production', ['web/production'], [])], now});
  assert.deepEqual(matrix.environments, ['production', 'qa']);
  assert.equal(row(matrix, 'TOKEN').cells.qa.status, 'present');
});
