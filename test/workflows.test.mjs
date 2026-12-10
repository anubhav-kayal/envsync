import assert from 'node:assert/strict';
import test from 'node:test';
import {scan} from '../src/scan.mjs';
import {doctor} from '../src/policy.mjs';

const file = '.github/workflows/build.yml';

test('workflow scanner distinguishes secret, variable, and dynamic contexts', () => {
  const source = [
    'jobs:',
    '  build:',
    '    env:',
    '      PORT: ${{ vars.port }}',
    "      TOKEN: ${{ secrets['TOKEN'] }}",
    '      INDIRECT: ${{ secrets[inputs.name] }}',
    '    steps:',
    '      - run: echo ${{ env.PORT }}',
    '      # ${{ secrets.COMMENT }}',
  ].join('\n');
  const report = scan({files: [file], read: () => source});
  assert.deepEqual(report.references.map(ref => [ref.key, ref.runtime, ref.confidence, ref.line]), [
    ['PORT', 'github-vars', 'confirmed', 4],
    ['TOKEN', 'github-secrets', 'confirmed', 5],
    [undefined, 'github-secrets', 'unresolved', 6],
    ['PORT', 'github-env', 'confirmed', 8],
  ]);
});

test('workflow references stay separate from application security assertions', () => {
  const files = new Map([
    [file, 'env:\n  TEST_TOKEN: ${{ secrets.TEST_TOKEN }}'],
    ['index.ts', 'const required = process.env.DATABASE_URL;'],
  ]);
  const facts = scan({files: [...files.keys()], read: name => files.get(name)});
  const target = {id: 'app/prod', root: '.', scope: 'prod', properties: {}, required: []};
  const report = doctor(facts, [target], new Map());
  assert.deepEqual(report.findings.map(finding => finding.key), ['DATABASE_URL']);
});

test('invalid and aliased workflow input is recorded rather than expanded', () => {
  const bad = scan({files: [file], read: () => 'jobs: [broken'});
  assert.deepEqual(bad.skipped, [{file, reason: 'workflow-yaml-error'}]);
  const alias = scan({files: [file], read: () => 'env: &base {}\njobs: *base'});
  assert.deepEqual(alias.skipped, [{file, reason: 'workflow-yaml-alias'}]);
});
