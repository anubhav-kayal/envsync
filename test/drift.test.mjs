import assert from 'node:assert/strict';
import test from 'node:test';
import {compareInventories, driftPolicy} from '../src/drift.mjs';

const now = Date.parse('2026-12-10T00:00:00Z');
const staging = {
  scope: 'staging', complete: true, observedAt: '2026-12-09T03:00:00Z',
  keys: ['EXPERIMENT', 'TRACE_ONLY', 'SHARED'],
};
const production = {
  scope: 'production', complete: true, observedAt: '2026-12-09T04:00:00Z',
  keys: ['PROD_CONFIG', 'SHARED'],
};
const exception = {
  key: 'EXPERIMENT', presentIn: 'staging', absentIn: 'production',
  expiresAt: '2026-12-11T00:00:00Z', owner: 'billing', reason: 'Staging experiment',
};

test('drift exceptions are directional, scope-specific, and expire', () => {
  const checks = compareInventories(staging, production, [exception], now);
  assert.deepEqual(checks.map(({key, status}) => [key, status]), [
    ['EXPERIMENT', 'approved-difference'],
    ['PROD_CONFIG', 'absent-at-snapshot'],
    ['TRACE_ONLY', 'absent-at-snapshot'],
  ]);
  assert.deepEqual(checks[0].approval, {owner: exception.owner, expiresAt: exception.expiresAt});
  assert.equal(checks[0].observations.missing, production.observedAt);
  const reversed = {...exception, presentIn: 'production', absentIn: 'staging'};
  assert.equal(compareInventories(staging, production, [reversed], now)[0].status, 'absent-at-snapshot');
  assert.equal(compareInventories(staging, production, [exception], Date.parse(exception.expiresAt))[0].status, 'absent-at-snapshot');
});

test('an exception cannot turn incomplete inventory into evidence of absence', () => {
  const partial = {...production, complete: false};
  assert.equal(compareInventories(staging, partial, [exception], now)[0].status, 'unknown');
  assert.equal(compareInventories(staging, partial, [exception], now)[0].approval, undefined);
});

test('policy rejects duplicate exceptions and invalid scope or expiry', () => {
  const policy = entries => driftPolicy(JSON.stringify({exceptions: entries}));
  assert.deepEqual(policy([exception]), [exception]);
  assert.throws(() => policy([exception, exception]), /Duplicate/);
  for (const change of [{expiresAt: ''}, {absentIn: 'staging'}, {owner: ''}, {reason: ''}]) {
    assert.throws(() => policy([{...exception, ...change}]), /Invalid/);
  }
});

test('same-scope historical observations can be compared without exceptions', () => {
  const newer = {...staging, keys: ['EXPERIMENT', 'SHARED']};
  assert.throws(() => compareInventories(staging, newer, [exception], now), /distinct scopes/);
  const checks = compareInventories(staging, newer, [], now);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].key, 'TRACE_ONLY');
});

test('reversing input order does not reverse the factual direction', () => {
  const forward = compareInventories(staging, production, [exception], now);
  const reverse = compareInventories(production, staging, [exception], now);
  assert.deepEqual(forward, reverse);
});

test('matching inventories yield no differences even with an unrelated approval', () => {
  const matching = {...production, keys: [...staging.keys]};
  assert.deepEqual(compareInventories(staging, matching, [exception], now), []);
});
