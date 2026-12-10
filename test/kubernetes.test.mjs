import assert from 'node:assert/strict';
import test from 'node:test';
import {contract, doctor, guard} from '../src/policy.mjs';
import {dependencyGraph} from '../src/intelligence.mjs';

const mapping = {file: 'deployment.yaml', workload: 'billing', container: 'api'};
const manifest = key => `
kind: Deployment
metadata:
  name: billing
spec:
  template:
    spec:
      containers:
        - name: api
          env:
            - name: DB_URL
              valueFrom:
                secretKeyRef:
                  name: billing-credentials
                  key: ${key}
            - name: STATIC
              value: synthetic-secret
`;

function targets(resource) {
  const data = {
    'envsync.json': JSON.stringify({targets: [
      {component: 'billing', environment: 'prod', root: '.', scope: 'prod', schema: 'schema.json', kubernetes: mapping},
    ]}),
    'schema.json': JSON.stringify({
      type: 'object', properties: {DB_URL: {type: 'string'}}, required: ['DB_URL'],
    }),
    'deployment.yaml': resource,
  };
  return contract({read: path => data[path]});
}

test('Kubernetes records a key reference without guessing cluster readiness', () => {
  const result = doctor({references: [], skipped: []}, targets(manifest('DATABASE_URL')), new Map());
  assert.equal(result.checks[0].status, 'unknown');
  assert.deepEqual(result.checks[0].binding, {
    kind: 'unknown',
    resourceKind: 'Secret',
    resourceName: 'billing-credentials',
    resourceKey: 'DATABASE_URL',
    ...mapping,
  });
  const graph = dependencyGraph([], result.checks);
  assert(graph.nodes.some(node => node.label === 'Secret/billing-credentials/DATABASE_URL'));
  assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
});

test('Guard catches changed Kubernetes bindings', () => {
  const base = targets(manifest('DATABASE_URL'));
  const head = targets(manifest('OTHER_KEY'));
  assert.deepEqual(guard(base, head, {findings: []}, {findings: []}), [
    {rule: 'protected-binding-changed', target: 'billing/prod', key: 'DB_URL'},
  ]);
});

test('Kubernetes rejects ambiguous workloads', () => {
  const file = manifest('DATABASE_URL') + '\n---\n' + manifest('DATABASE_URL');
  assert.throws(() => targets(file), /one named Deployment/);
});
