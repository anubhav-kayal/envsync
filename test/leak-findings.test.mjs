import assert from 'node:assert/strict';
import test from 'node:test';
import {importGitleaks, leakFindings, newLeaks} from '../src/leak-findings.mjs';
import {safeReport} from '../src/server/report.mjs';
import {readPolicy} from '../src/policy.mjs';

const entry = {
  File: 'billing/config.ts', StartLine: 9, StartColumn: 2, RuleID: 'example-token',
  Secret: 'synthetic-raw-secret', Match: 'synthetic-match', Line: 'synthetic-line',
};
const targets = [{id: 'billing/prod', root: 'billing'}, {id: 'shipping/prod', root: 'shipping'}];
const parse = items => leakFindings(importGitleaks(JSON.stringify(items)), targets);

test('import retains only safe locations and detector metadata', () => {
  const findings = parse([entry]);
  assert.deepEqual(findings, [{
    rule: 'possible-secret-exposure', target: 'billing/prod', detector: 'example-token',
    evidence: [{file: 'billing/config.ts', line: 9, column: 2}],
  }]);
  const published = safeReport({version: 1, revision: 'a'.repeat(40), findings, checks: []});
  assert.equal(published.findings[0].detector, 'example-token');
  assert(!JSON.stringify(published).includes('synthetic'));
});

test('path escapes and bad report data are rejected', () => {
  for (const file of ['../billing/config.ts', '/billing/config.ts', 'billing\\config.ts']) {
    assert.throws(() => parse([{...entry, File: file}]), /path/);
  }
  assert.deepEqual(parse(null), []);
  assert.throws(() => parse([{...entry, StartLine: 0}]), /location/);
});

test('new detections use counts and ignore line shifts', () => {
  const baseline = parse([entry]);
  const shifted = {...entry, StartLine: 20};
  assert.deepEqual(newLeaks(baseline, parse([shifted])), []);
  assert.equal(newLeaks(baseline, parse([shifted, {...entry, StartLine: 25}])).length, 1);
});

test('secret exposure findings require an explicit blocking policy', () => {
  assert(!readPolicy('{}').blockingRules.includes('possible-secret-exposure'));
  const blocking = readPolicy('{"mode":"blocking","blockingRules":["possible-secret-exposure"]}');
  assert.deepEqual(blocking.blockingRules, ['possible-secret-exposure']);
});

test('findings outside configured source roots are omitted', () => {
  const report = parse([{...entry, File: 'docs/examples.md'}]);
  assert.deepEqual(report, []);
});

test('detection metadata carries the reported source location through a line shift', () => {
  const baseline = parse([entry]);
  const expanded = parse([{...entry, StartLine: 22}, {...entry, StartLine: 28}]);
  const added = newLeaks(baseline, expanded);
  assert.equal(added[0].evidence[0].line, 28);
});
