import {cleanup, fireEvent, render, screen, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {nextStep} from '../src/nextStep';
import {readinessOf} from '../src/readiness';
import {Directory} from '../src/routes/Directory';
import {acme, checks, directoryServer} from '../test-support/directory';
import {memoryStorage, withServices} from '../test-support/fake';

const row = (name: string, report: ReturnType<typeof checks> | null) => ({project: {id: name.toLowerCase(), name, description: '', restricted: false}, workspace: {id: 'w', name: 'W', description: '', role: 'owner'}, ready: readinessOf(report)});

test('the next step follows what is there: a workspace, a first project, a silent project, a gap, then nothing', () => {
  const base = {administrator: true, workspaces: 1, writable: 1};
  assert.equal(nextStep({...base, workspaces: 0, writable: 0, rows: []})?.id, 'workspace');
  assert.equal(nextStep({...base, workspaces: 0, writable: 0, administrator: false, rows: []})?.action, undefined, 'a member can only ask');
  assert.equal(nextStep({...base, rows: []})?.id, 'project');
  assert.equal(nextStep({...base, writable: 0, rows: []}), null, 'nobody here may add one, so nothing is suggested');
  assert.match(nextStep({...base, rows: [row('Gateway', null), row('Billing', checks('absent'))]})?.text ?? '', /Gateway has not reported yet/);
  assert.match(nextStep({...base, rows: [row('Billing', checks('present', 'absent', 'absent'))]})?.text ?? '', /Billing is missing 2 variables/);
  assert.equal(nextStep({...base, rows: [row('Ledger', checks('present'))]}), null);
});

function open(storage = memoryStorage(), server = directoryServer()) {
  render(withServices(<ToastProvider><Directory address={null} /></ToastProvider>, {fetch: server.fetch, storage}));
  return storage;
}

test('the guide shows one line with a way to act, and dismissing it keeps it away until the step changes', async () => {
  const storage = open();
  const guide = await screen.findByRole('region', {name: 'Next step'});
  assert.match(guide.textContent ?? '', /Next step\. Gateway has not reported yet\. Publish a scan from your pipeline\./);
  assert.equal(within(guide).getByRole('link', {name: 'Open Gateway'}).getAttribute('href'), '#/project/bare');
  fireEvent.click(within(guide).getByRole('button', {name: /Dismiss the next step/}));
  assert.equal(screen.queryByRole('region', {name: 'Next step'}), null);
  assert.equal(storage.map.get('envsync-next-step'), 'report');
  cleanup();
  open(storage);
  await screen.findByText(/you are an? /);
  assert.equal(screen.queryByRole('region', {name: 'Next step'}), null, 'it stays away on a later visit');
  cleanup();
  open(memoryStorage({'envsync-next-step': 'gap'}));
  assert.ok(await screen.findByRole('region', {name: 'Next step'}), 'a different step is not hidden by an older dismissal');
});

test('an empty organization is told to make a workspace, and the button opens that sheet', async () => {
  open(memoryStorage(), directoryServer({'GET /v1/organizations/o1/workspaces': {items: []}}));
  const guide = await screen.findByRole('region', {name: 'Next step'});
  assert.match(guide.textContent ?? '', /Make a workspace to hold your projects/);
  fireEvent.click(within(guide).getByRole('button', {name: 'New workspace'}));
  assert.ok(await screen.findByRole('dialog', {name: /workspace/i}));
  assert.equal(acme.id, 'o1');
});
