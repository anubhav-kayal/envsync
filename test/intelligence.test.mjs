import assert from 'node:assert/strict';
import test from 'node:test';
import {impact, diagnose, correlate} from '../src/intelligence.mjs';

test('impact preserves reference evidence and selects matching target checks', () => {
  const evidence = {key: 'REDIS_URL', file: 'src/redis.ts', line: 3, column: 12};
  const report = {
    references: [evidence, {...evidence, key: 'PORT'}],
    checks: [
      {key: 'REDIS_URL', target: 'billing/prod', status: 'absent'},
      {key: 'PORT', target: 'billing/prod', status: 'present'},
    ],
    skipped: [],
  };
  const result = impact(report, 'REDIS_URL');
  assert.deepEqual(result.references, [evidence]);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].status, 'absent');
});

test('diagnosis uses allowlisted patterns and omits raw log text', () => {
  const log = 'ECONNREFUSED 127.0.0.1:6379 synthetic-secret';
  const checks = [
    {key: 'REDIS_URL', target: 'billing/prod', status: 'absent', evidence: []},
    {key: 'REDIS_URL', target: 'billing/test', status: 'present', evidence: []},
  ];
  const result = diagnose(log, checks);
  assert.equal(result.length, 1);
  assert.equal(result[0].confidence, 'inferred');
  assert.equal(result[0].target, 'billing/prod');
  assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
});

test('history distinguishes deployment identifiers from temporal proximity', () => {
  const result = correlate([
    {key: 'DATABASE_URL', occurredAt: '2026-12-09T12:45:00Z'},
    {key: 'PORT', occurredAt: '2026-12-09T10:00:00Z', deploymentId: 'build-id'},
    {key: 'OTHER', occurredAt: '2026-12-09T13:45:00Z'},
  ], {id: 'build-id', occurredAt: '2026-12-09T13:00:00Z'});
  assert.deepEqual(result.map(event => [event.key, event.confidence]), [
    ['DATABASE_URL', 'time-window'], ['PORT', 'deployment-id'],
  ]);
});
