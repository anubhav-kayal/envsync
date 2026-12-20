import {render, screen, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {ProjectVariables} from '../src/routes/ProjectVariables';
import {VariableRail} from '../src/routes/VariableRail';
import type {VariableRow} from '../src/types';
import {inOrder, reasonText, verdictOf} from '../src/variables';
import {problem, withServices} from '../test-support/fake';
import {projectServer, variables} from '../test-support/project';

const rows = variables.items as unknown as VariableRow[];

test('the verdict names where a variable is missing and who requires it, or why it is unknown, or what is not checked', () => {
  const environments = ['development', 'staging', 'production'];
  assert.deepEqual(verdictOf(rows[0]!, environments), {kind: 'miss', text: 'Missing in production. Required by billing/production.'});
  assert.deepEqual(verdictOf(rows[1]!, environments), {kind: 'unk', text: 'Unknown in production: no inventory has been published for this scope.'});
  assert.equal(verdictOf(rows[2]!, environments).kind, 'ok');
  const gap = {...rows[2]!, cells: {...rows[2]!.cells, staging: null}};
  assert.match(verdictOf(gap, environments).text, /Nothing checks it in staging/);
  assert.match(verdictOf({...rows[2]!, state: 'untracked', cells: {}}, environments).text, /No check covers this name/);
});

test('environments are listed development, staging, production, then the rest by name, and a reason is a sentence', () => {
  assert.deepEqual(inOrder(['production', 'qa', 'development', 'staging', 'demo']), ['development', 'staging', 'production', 'demo', 'qa']);
  assert.equal(reasonText('older-cli'), 'published by an older EnvSync CLI');
  assert.equal(reasonText('something-new'), 'the evidence does not say');
});

test('the rail shows both sources when they disagree, the files that read the name and the findings, and no placeholder', () => {
  const first = rows[0]!;
  const target = first.cells.production!.targets[0]!;
  const disagreeing = {...first, cells: {...first.cells, production: {...first.cells.production!, disagree: true, targets: [{...target, disagree: true, sources: [
    {source: 'scan', status: 'present', observedAt: new Date(Date.now() - 3600000).toISOString()}, {source: 'inventory', status: 'missing', observedAt: new Date().toISOString()}]}]}}} as VariableRow;
  render(<VariableRail row={disagreeing} environments={['development', 'staging', 'production']} project="billing" />);
  const rail = screen.getByRole('complementary', {name: 'Evidence for DATABASE_URL'});
  assert.match(rail.textContent ?? '', /scan · present · 1 hour ago/);
  assert.match(rail.textContent ?? '', /inventory · missing · just now/);
  assert.match(rail.textContent ?? '', /the sources disagree/);
  assert.match(rail.textContent ?? '', /src\/db\/client\.ts:12/);
  assert.match(rail.textContent ?? '', /missing required/);
  assert.equal(screen.getByRole('link', {name: 'See the checks'}).getAttribute('href'), '#/project/billing/evidence');
});

test('an environment nothing checks says so in the rail, and more references than are listed are counted', () => {
  const row = {...rows[1]!, referenceCount: 14} as VariableRow;
  render(<VariableRail row={row} environments={['development', 'staging', 'production']} project="billing" />);
  assert.match(screen.getByRole('complementary').textContent ?? '', /Nothing checks this name in staging\..*and 13 more/);
});
