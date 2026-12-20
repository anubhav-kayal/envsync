import './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ago, readinessOf, stripsOf} from '../src/readiness';
import type {Report} from '../src/types';

const check = (key: string, target: string, status: 'present' | 'absent' | 'unknown') => ({key, target, status, evidence: []});
const report = (...checks: ReturnType<typeof check>[]): Report => ({checks, findings: []});

test('one strip per environment, one bar per variable in the same order, development before production', () => {
  const strips = stripsOf(report(
    check('A', 'billing/production', 'absent'), check('B', 'billing/production', 'present'),
    check('A', 'billing/development', 'present'), check('B', 'billing/development', 'unknown'),
    check('A', 'billing/preview', 'present')));
  assert.deepEqual(strips.map(strip => [strip.name, strip.label]), [['development', 'dev'], ['production', 'prod'], ['preview', 'prev']]);
  assert.deepEqual(strips.map(strip => strip.cells), [['ok', 'unk'], ['miss', 'ok'], ['ok', 'unk']]);
});

test('a variable with several targets in one environment shows its worst state', () => {
  const [strip] = stripsOf(report(check('A', 'a/production', 'present'), check('A', 'b/production', 'absent')));
  assert.deepEqual(strip?.cells, ['miss']);
});

test('readiness is a shape and a sentence, and the worst sorts first', () => {
  assert.deepEqual([readinessOf(null).rank, readinessOf(null).sentence], [3, 'No report yet']);
  assert.equal(readinessOf(report(check('A', 'a/production', 'present'))).sentence, 'Ready');
  assert.equal(readinessOf(report(check('A', 'a/staging', 'present'), check('A', 'a/production', 'present'))).sentence, 'Ready everywhere');
  assert.equal(readinessOf(report(check('A', 'a/production', 'present'), check('B', 'a/production', 'unknown'))).sentence, '1 unknown');
  const bad = readinessOf(report(check('A', 'a/production', 'absent'), check('B', 'a/production', 'absent'), check('C', 'a/staging', 'unknown')));
  assert.deepEqual([bad.rank, bad.kind, bad.sentence, bad.missing, bad.unknown], [0, 'miss', '2 missing in production', 2, 1]);
  assert.equal(readinessOf(report(check('A', 'a/staging', 'absent'), check('A', 'a/production', 'absent'))).sentence, '2 missing');
});

test('times are said as a person would', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(ago('2026-12-21T11:56:00Z', now), '4 min ago');
  assert.equal(ago('2026-12-21T11:59:50Z', now), 'just now');
  assert.equal(ago('2026-12-21T10:00:00Z', now), '2 hours ago');
  assert.equal(ago('2026-12-20T11:00:00Z', now), 'yesterday');
  assert.equal(ago('2026-12-16T12:00:00Z', now), '5 days ago');
  assert.equal(ago(undefined, now), '');
});
