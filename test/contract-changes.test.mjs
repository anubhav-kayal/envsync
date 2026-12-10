import assert from 'node:assert/strict';
import test from 'node:test';
import {changedConstraints, compareContracts} from '../src/contract-changes.mjs';
import {guard, readPolicy} from '../src/policy.mjs';

const base = {
  id: 'billing/prod', root: 'billing', scope: 'prod',
  required: ['DATABASE_URL'],
  properties: {
    DATABASE_URL: {type: 'string', 'x-envsync-sensitive': true},
    PORT: {type: 'integer', minimum: 1, maximum: 65535},
    LEGACY: {type: 'string'},
  },
};
const head = {
  ...base,
  properties: {
    DATABASE_URL: {type: 'string', format: 'uri'},
    PORT: {type: 'integer', minimum: 0, maximum: 32000},
    NEW_FEATURE: {type: 'boolean'},
  },
};
const report = {findings: []};

test('tightening is reported independently of widening, with no value evidence', () => {
  assert.deepEqual(changedConstraints(base.properties.PORT, head.properties.PORT), ['maximum']);
  assert.deepEqual(changedConstraints(base.properties.DATABASE_URL, head.properties.DATABASE_URL), ['format', 'sensitivity']);
  assert.deepEqual(changedConstraints({type: 'integer', minimum: 5}, {type: 'integer', minimum: 0}), []);
});

test('Guard flags stricter rules and removal of an optional key still referenced in the target', () => {
  const refs = [
    {file: 'billing/index.ts', key: 'LEGACY', line: 1, column: 1},
    {file: 'unrelated/index.ts', key: 'PORT', line: 1, column: 1},
  ];
  const findings = guard([base], [head], report, report, refs);
  assert.deepEqual(findings.map(({rule, key, changes}) => [rule, key, changes]), [
    ['contract-tightened', 'DATABASE_URL', ['format', 'sensitivity']],
    ['referenced-key-removed', 'LEGACY', undefined],
    ['contract-tightened', 'PORT', ['maximum']],
  ]);
  assert.deepEqual(findings[1].evidence, [refs[0]]);
  assert.deepEqual(findings[2].evidence, []);
  assert(readPolicy('{}').blockingRules.includes('contract-tightened'));
});

test('schema diff includes widening, removals, additions, and required flags', () => {
  const next = {...head, required: [...head.required, 'NEW_FEATURE', 'PORT']};
  assert.deepEqual(compareContracts(base, next), [
    {key: 'DATABASE_URL', status: 'changed', changes: ['format', 'x-envsync-sensitive']},
    {key: 'LEGACY', status: 'removed'},
    {key: 'NEW_FEATURE', status: 'added'},
    {key: 'PORT', status: 'changed', changes: ['minimum', 'maximum', 'required']},
  ]);
});
