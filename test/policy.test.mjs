import assert from 'node:assert/strict';
import test from 'node:test';
import {doctor, guard, inventory, parseDotenv, readiness, readPolicy, suggestRule, validate} from '../src/policy.mjs';

const target = {
  id: 'app/prod', root: '.', scope: 'prod', required: ['TOKEN'],
  properties: {TOKEN: {type: 'string', minLength: 12}, PORT: {type: 'integer', minimum: 1, maximum: 65535}},
};

test('absence requires fresh and complete evidence within the target scope', () => {
  const observedAt = '2026-12-09T00:00:00Z';
  const now = Date.parse(observedAt) + 1000;
  const snapshot = inventory({observedAt, scope: 'prod', complete: true, keys: ['PORT']});
  assert.equal(readiness(snapshot, 'prod', 'PORT', now).status, 'present');
  assert.equal(readiness(snapshot, 'prod', 'TOKEN', now).status, 'absent');
  assert.equal(readiness(snapshot, 'staging', 'TOKEN', now).status, 'unknown');
  assert.equal(readiness({...snapshot, complete: false}, 'prod', 'TOKEN', now).status, 'unknown');
  assert.equal(readiness(snapshot, 'prod', 'TOKEN', now + 86400000).status, 'unknown');
});

test('validation reports duplicates and constraints without values', () => {
  const dotenv = parseDotenv('TOKEN=canary\nPORT=70000\nPORT=80000\n');
  const findings = validate(target, dotenv);
  assert.deepEqual(findings.map(finding => finding.rule), ['duplicate-key', 'invalid-value', 'invalid-value']);
  assert.equal(JSON.stringify(findings).includes('canary'), false);
});

test('guard catches deleted requirements and ignores an unchanged finding', () => {
  const facts = {references: [], skipped: []};
  const snapshot = inventory({observedAt: new Date().toISOString(), scope: 'prod', complete: true, keys: []});
  const report = doctor(facts, [target], new Map([['prod', snapshot]]));
  assert.equal(report.checks[0].status, 'absent');
  assert.deepEqual(guard([target], [target], report, report), []);
  const head = {...target, required: []};
  assert.deepEqual(guard([target], [head], report, doctor(facts, [head], new Map())), [
    {rule: 'required-key-removed', target: target.id, key: 'TOKEN'},
  ]);
});

test('Guard policy defaults to advisory and rejects unknown options and rules', () => {
  assert.equal(readPolicy('{}').mode, 'advisory');
  assert.throws(() => readPolicy('{"enabled":false}'));
  assert.throws(() => readPolicy('{"blockingRules":["made-up-rule"]}'));
  const policy = readPolicy('{"mode":"blocking","blockingRules":[],"requireFreshInventory":true}');
  assert.deepEqual(policy.blockingRules, ['required-inventory-unknown']);
});

test('dotenv keeps quoted dollars and escapes literal and rejects interpolation', () => {
  const {values, findings} = parseDotenv([
    "SINGLE='pa$word'",
    'QUOTE="say \\"hi\\""',
    'ESCAPED="cost\\$HOME"',
    'LINES="a\\nb"',
    'COMMENT=plain # was $OLD',
  ].join('\n'));
  assert.deepEqual(findings, []);
  assert.deepEqual(Object.fromEntries(values), {
    SINGLE: 'pa$word', QUOTE: 'say "hi"', ESCAPED: 'cost$HOME', LINES: 'a\nb', COMMENT: 'plain',
  });
  for (const line of ['A=$HOME', 'A="${HOME}"', 'A="$(id)"', 'A="\\q"', 'A="open', "A='open"]) {
    assert.equal(parseDotenv(line).findings[0]?.rule, 'unsupported-dotenv-line', line);
  }
});

test('a rejected line is reported once and only declared names are echoed', () => {
  const findings = validate(target, parseDotenv('TOKEN=$OTHER\nc2VjcmV0Y2FuYXJ5=$x\n'));
  assert.deepEqual(findings, [
    {rule: 'unsupported-dotenv-line', key: 'TOKEN', line: 1},
    {rule: 'unsupported-dotenv-line', line: 2},
  ]);
});

test('unknown readiness explains the gap and honors a custom maximum age', () => {
  const observedAt = new Date(Date.now() - 48 * 3600000).toISOString();
  const snapshot = {observedAt, scope: 'prod', complete: true, keys: []};
  const check = (snapshots, options) => doctor({references: [], skipped: []}, [target], snapshots, options).checks[0];
  assert.equal(check(new Map()).reason, 'no-inventory-for-scope');
  assert.equal(check(new Map([['prod', snapshot]])).reason, 'stale-inventory');
  assert.equal(check(new Map([['prod', snapshot]]), {maxAgeMs: 72 * 3600000}).status, 'absent');
  const partial = {...snapshot, observedAt: new Date().toISOString(), complete: false};
  assert.equal(check(new Map([['prod', partial]])).reason, 'partial-inventory');
});

test('sensitive keys are flagged under each public bundler prefix', () => {
  const keys = ['NEXT_PUBLIC_A', 'VITE_A', 'REACT_APP_A', 'EXPO_PUBLIC_A', 'NUXT_PUBLIC_A', 'GATSBY_A', 'PUBLIC_A'];
  const exposed = {
    ...target, required: [],
    properties: Object.fromEntries([...keys, 'SERVER_A'].map(key => [key, {type: 'string', 'x-envsync-sensitive': true}])),
  };
  const references = [...keys, 'SERVER_A'].map(key => ({key, file: 'a.js', line: 1, column: 1}));
  const report = doctor({references, skipped: []}, [exposed], new Map());
  assert.deepEqual(report.findings.map(finding => finding.key), keys);
});

test('init suggestions follow common variable names', () => {
  assert.equal(suggestRule('PORT').type, 'integer');
  assert.equal(suggestRule('DATABASE_URL').format, 'uri');
  assert.equal(suggestRule('CACHE_ENABLED').type, 'boolean');
  assert.deepEqual(suggestRule('PASSPORT'), {type: 'string'});
});

test('each check names the scope of its target, so a report can be joined to inventories', () => {
  const snapshot = inventory({observedAt: new Date().toISOString(), scope: 'prod', complete: true, keys: ['TOKEN']});
  const {checks} = doctor({references: [], skipped: []}, [target], new Map([['prod', snapshot]]));
  assert.equal(checks[0].scope, 'prod');
  assert.equal(checks[0].status, 'present');
});

test('a doctor check carries the observation time as a UTC timestamp even when the inventory used an offset', () => {
  const snapshot = {observedAt: '2026-12-20T21:31:34.269+00:00', scope: 'prod', complete: true, keys: ['TOKEN']};
  const {checks} = doctor({references: [], skipped: []}, [target], new Map([['prod', snapshot]]));
  assert.equal(checks[0].observedAt, '2026-12-20T21:31:34.269Z');
  const none = doctor({references: [], skipped: []}, [target], new Map()).checks[0];
  assert.equal('observedAt' in none, false);
});
