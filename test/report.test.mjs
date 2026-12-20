import assert from 'node:assert/strict';
import test from 'node:test';
import {safeReport} from '../src/server/report.mjs';

const revision = 'a'.repeat(40);
const report = checks => ({version: 1, revision, findings: [], checks});
const check = extra => ({target: 'web/production', key: 'DATABASE_URL', status: 'present', evidence: [], ...extra});

test('a report from an older CLI is still accepted, with none of the newer fields', () => {
  const kept = safeReport(report([check({})])).checks[0];
  assert.deepEqual(kept, check({}));
});

test('a check keeps its scope, reason, observation time and binding', () => {
  const kept = safeReport(report([check({
    status: 'unknown', scope: 'prod-web', reason: 'stale-inventory', observedAt: '2026-12-01T10:00:00Z',
    binding: {kind: 'inventory', key: 'DB_URL', file: 'compose.yaml', service: 'web'},
  })])).checks[0];
  assert.equal(kept.scope, 'prod-web');
  assert.equal(kept.reason, 'stale-inventory');
  assert.equal(kept.observedAt, '2026-12-01T10:00:00.000Z');
  assert.deepEqual(kept.binding, {kind: 'inventory', key: 'DB_URL', file: 'compose.yaml', service: 'web'});
});

test('only the named binding fields survive, and malformed optional ones are left out rather than refusing the report', () => {
  const kept = safeReport(report([check({binding: {kind: 'literal', value: 'canary-value'}})])).checks[0];
  assert.deepEqual(kept.binding, {kind: 'literal'});
  const dropped = {scope: 'a b', reason: 'Not Valid', observedAt: 'yesterday', binding: {kind: 'secret'}};
  assert.deepEqual(safeReport(report([check(dropped)])).checks[0], check({}));
  const noKey = safeReport(report([check({binding: {kind: 'inventory', key: '1-bad', service: 'web'}})])).checks[0];
  assert.deepEqual(noKey.binding, {kind: 'inventory', service: 'web'});
  assert.equal(safeReport(report([check({binding: 'inventory'})])).checks[0].binding, undefined);
});

test('an offset observation time is normalised and a long Kubernetes workload name is kept', () => {
  const workload = 'w'.repeat(150);
  const kept = safeReport(report([check({
    scope: 's'.repeat(150), observedAt: '2026-12-20T21:31:34.269+00:00', binding: {kind: 'inventory', workload},
  })])).checks[0];
  assert.equal(kept.observedAt, '2026-12-20T21:31:34.269Z');
  assert.equal(kept.binding.workload, workload);
  assert.equal(kept.scope.length, 150);
});
