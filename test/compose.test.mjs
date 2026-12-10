import assert from 'node:assert/strict';
import test from 'node:test';
import {readWiring} from '../src/compose.mjs';
import {contract, doctor, guard} from '../src/policy.mjs';

const target = {
  component: 'billing', environment: 'production', root: 'billing', scope: 'payments',
  schema: 'schema.json', compose: 'compose.yaml', service: 'billing',
};
const facts = {
  references: [{key: 'DB_URL', file: 'billing/index.ts', line: 1, column: 1}],
  skipped: [],
};

function targets(compose) {
  const files = {
    'envsync.json': JSON.stringify({targets: [target]}),
    'schema.json': JSON.stringify({
      type: 'object', properties: {DB_URL: {type: 'string'}}, required: ['DB_URL'],
    }),
    'compose.yaml': compose,
  };
  return contract({read: file => files[file]});
}

const mapped = 'services:\n  billing:\n    environment:\n      DB_URL: ${PAYMENT_DATABASE}\n';
const snapshot = {
  scope: 'payments', observedAt: new Date().toISOString(), complete: true, keys: ['DB_URL'],
};
const inventory = new Map([[snapshot.scope, snapshot]]);

test('Compose traces the application key to a distinct caller inventory key', () => {
  const report = doctor(facts, targets(mapped), inventory);
  assert.equal(report.checks[0].status, 'absent');
  assert.deepEqual(report.findings[0].binding, {
    kind: 'inventory', file: 'compose.yaml', service: 'billing', key: 'PAYMENT_DATABASE',
  });
  assert.equal(report.findings[0].evidence[0].key, 'DB_URL');
});

test('unsupported interpolation stays unknown and removal cannot hide a missing key', () => {
  const baseTargets = targets(mapped);
  const nextTargets = targets(mapped.replace('${PAYMENT_DATABASE}', '${PAYMENT_DATABASE:-synthetic-canary}'));
  const before = doctor(facts, baseTargets, inventory);
  const after = doctor(facts, nextTargets, inventory);
  assert.equal(after.checks[0].status, 'unknown');
  assert.equal(JSON.stringify(after).includes('synthetic-canary'), false);
  assert.equal(guard(baseTargets, nextTargets, before, after)[0].rule, 'protected-binding-changed');
});

test('Compose supports list entries and retains no literal values', () => {
  const wiring = readWiring({read: () => [
    'services:',
    '  billing:',
    '    environment:',
    '      - PORT',
    '      - DB_URL=$PAYMENT_DATABASE',
    '      - STATIC=synthetic-canary',
  ].join('\n')}, 'compose.yaml', 'billing');
  assert.deepEqual([...wiring], [
    ['PORT', {kind: 'inventory', key: 'PORT'}],
    ['DB_URL', {kind: 'inventory', key: 'PAYMENT_DATABASE'}],
    ['STATIC', {kind: 'literal'}],
  ]);
});

test('Compose rejects aliases and duplicate keys', () => {
  const alias = 'services:\n  original: &original {}\n  billing: *original';
  const duplicate = mapped + '      DB_URL: ${OTHER_DB}\n';
  assert.throws(() => targets(alias));
  assert.throws(() => targets(duplicate));
});
