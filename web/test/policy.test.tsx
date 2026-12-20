import {cleanup, fireEvent, render, screen, waitFor, within} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {GuardPolicy, effective} from '../src/routes/GuardPolicy';
import {problem, withServices} from '../test-support/fake';
import {projectServer} from '../test-support/project';

function show(server: ReturnType<typeof projectServer>, canEdit = true) {
  render(withServices(<ToastProvider><GuardPolicy project="billing" canEdit={canEdit} /></ToastProvider>, {fetch: server.fetch}));
}

test('what was never set is read as the server reads it: advisory, the six default rules, stale inventory allowed', () => {
  const now = effective({version: 0, policy: {}});
  assert.equal(now.mode, 'advisory');
  assert.equal(now.blockingRules.length, 6);
  assert.equal(now.fresh, false);
});

test('the policy is read in words, with its mode as a shape and a word and each blocking rule listed', async () => {
  show(projectServer());
  const card = await screen.findByRole('region', {name: 'Guard policy'});
  assert.match(card.textContent ?? '', /Blocking.*fails the guard/);
  assert.match(card.textContent ?? '', /A required variable is missing.*A possible secret is exposed/);
  assert.doesNotMatch(card.textContent ?? '', /A contract became stricter/);
});

test('a person who cannot edit sees no edit button and is told who can', async () => {
  show(projectServer(), false);
  await screen.findByRole('region', {name: 'Guard policy'});
  assert.equal(screen.queryByRole('button', {name: 'Edit policy'}), null);
  assert.match(document.body.textContent ?? '', /Maintainers and above change the policy/);
});

test('saving sends the whole choice as a merge patch with the version it was read at, then reads the policy again', async () => {
  let version = 2;
  const server = projectServer({
    'GET /v1/projects/billing/policy': () => ({version, policy: {mode: 'blocking', blockingRules: ['missing-required']}}),
    'PATCH /v1/projects/billing/policy': () => { version = 3; return {version, policy: {}}; },
  });
  show(server);
  fireEvent.click(await screen.findByRole('button', {name: 'Edit policy'}));
  const sheet = await screen.findByRole('dialog', {name: 'Edit the guard policy'});
  fireEvent.change(within(sheet).getByLabelText('Mode'), {target: {value: 'advisory'}});
  fireEvent.click(within(sheet).getByLabelText('A contract became stricter'));
  fireEvent.click(within(sheet).getByLabelText('Block when an inventory is too old or incomplete'));
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save policy'}));
  await waitFor(() => assert.equal(server.seen.filter(item => item.method === 'GET' && item.path.endsWith('/policy')).length, 2));
  const patch = server.seen.find(item => item.method === 'PATCH')!;
  assert.deepEqual(patch.body, {mode: 'advisory', blockingRules: ['missing-required', 'contract-tightened'], requireFreshInventory: true});
  assert.equal(patch.headers['if-match'], '"2"');
  assert.equal(patch.headers['content-type'], 'application/merge-patch+json');
  assert.match(document.querySelector('.toasts')?.textContent ?? '', /guard policy is saved/);
});

test('an edit on top of someone else\'s is refused with what to do, and a refusal keeps the sheet open', async () => {
  show(projectServer({'PATCH /v1/projects/billing/policy': problem(412, 'Project policy changed')}));
  fireEvent.click(await screen.findByRole('button', {name: 'Edit policy'}));
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(within(sheet).getByRole('button', {name: 'Save policy'}));
  await within(sheet).findByText(/Someone changed this policy while you were editing/);
  cleanup();
  show(projectServer({'GET /v1/projects/billing/policy': problem(403, 'You do not have permission to do that.')}));
  assert.match((await screen.findByRole('alert')).textContent ?? '', /do not have permission/);
});
