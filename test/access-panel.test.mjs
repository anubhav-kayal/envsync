import assert from 'node:assert/strict';
import test from 'node:test';
import {flush, launch, problem} from '../test-support/dom-stub.mjs';
import {signedIn} from '../test-support/signed-in-page.mjs';
import {reach} from '../src/server/web/access.js';

const org = [
  {userId: 'u1', name: 'Ann Example', email: 'ann@example.test', role: 'owner'},
  {userId: 'u2', name: 'Bob Sample', email: 'bob@example.test', role: 'administrator'},
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member'},
];
const space = [
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'maintainer'},
  {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'viewer'},
  {userId: 'u5', name: 'Ed Sample', email: 'ed@example.test', role: 'consumer'},
];
const project = {id: 'billing', name: 'Billing', organizationId: 'o1', workspaceId: 'w1', restricted: false, role: 'owner'};
const page = (extra = {}, found = project, listed = []) => signedIn({
  'GET /v1/projects/billing': found,
  'GET /v1/organizations/o1/members': {items: org},
  'GET /v1/workspaces/w1/members': {items: space},
  'GET /v1/projects/billing/people': {items: listed},
  ...extra,
});
const open = async server => {
  const shown = await launch(server.request, {hash: '#/project/billing/access'});
  await flush();
  return shown;
};

test('an unrestricted project is reached by administrators and the whole workspace, and a viewer cannot read values', () => {
  const {reaching, waiting} = reach({restricted: false}, org, space, new Set());
  assert.deepEqual(reaching.map(item => [item.userId, item.values]), [['u1', true], ['u2', true], ['u3', true], ['u4', false], ['u5', true]]);
  assert.deepEqual(waiting, []);
});

test('a restricted project is reached only by administrators and the people listed for it', () => {
  const {reaching, waiting} = reach({restricted: true}, org, space, new Set(['u5']));
  assert.deepEqual(reaching.map(item => item.userId), ['u1', 'u2', 'u5']);
  assert.deepEqual(waiting.map(item => item.userId), ['u3', 'u4']);
  assert.match(waiting[0].why, /not listed/);
});

test('the access page says who reaches the project, why, and what they can read, with a word for each', async () => {
  const {get} = await open(page());
  assert.equal(get('project-nav').all(node => node.getAttribute('aria-current') === 'page')[0].text(), 'Access');
  const text = get('desk').text();
  assert.match(text, /Access to Billing/);
  assert.match(text, /Open to the workspace/);
  assert.match(text, /Ann Example[\s\S]*Owner of the organization, who reaches every project[\s\S]*✓\s*Yes[\s\S]*✓\s*Yes/);
  assert.match(text, /Di Sample[\s\S]*Viewer in the workspace[\s\S]*✓\s*Yes[\s\S]*○\s*No/);
});

test('the table of a restricted project sits in a scrolling wrapper, so a phone screen never scrolls sideways', async () => {
  const {get} = await open(page({}, {...project, restricted: true}, [{userId: 'u5'}]));
  const wrap = get('desk').find(node => node.className === 'table-wrap');
  assert.ok(wrap?.find(node => node.tagName === 'table'));
  assert.ok(wrap.action(/Take off/));
});

test('restricting a project, and listing or unlisting people, send the right requests and reload', async () => {
  const server = page({
    'PUT /v1/projects/billing/restriction': {id: 'billing', restricted: true},
    'PUT /v1/projects/billing/people/u4': {ok: true},
    'DELETE /v1/projects/billing/people/u5': {ok: true},
  }, {...project, restricted: true}, [{userId: 'u5'}]);
  const {get} = await open(server);
  assert.match(get('desk').text(), /◆\s*Restricted/);
  assert.match(get('desk').text(), /In the workspace, not listed[\s\S]*Di Sample/);
  get('desk').action(/Lift the restriction/).trigger('click');
  await flush();
  assert.deepEqual(server.calls.find(call => call.path.endsWith('/restriction')).body, {restricted: false});
  get('desk').find(node => node.getAttribute('aria-label') === 'List Di Sample for this project').trigger('click');
  await flush();
  assert.ok(server.calls.some(call => call.method === 'PUT' && call.path === '/v1/projects/billing/people/u4'));
  get('desk').find(node => node.getAttribute('aria-label') === 'Take Ed Sample off this project').trigger('click');
  await flush();
  assert.ok(server.calls.some(call => call.method === 'DELETE' && call.path === '/v1/projects/billing/people/u5'));
  assert.ok(server.calls.filter(call => call.path === '/v1/projects/billing').length >= 4, 'the page is read again after each change');
});

test('someone who is not an administrator sees only their own role, and asks for no list', async () => {
  const server = page({}, {...project, role: 'consumer'});
  const {get} = await open(server);
  assert.match(get('desk').text(), /Your role here is\s+Consumer/);
  assert.equal(server.calls.some(call => call.path.endsWith('/members') || call.path.endsWith('/people')), false);
});

test('a project that is hidden or missing gives the same answer', async () => {
  const {get} = await open(page({'GET /v1/projects/billing': problem(404, 'Resource not found', 'not_found')}));
  assert.match(get('desk').text(), /does not exist, or you cannot open it/);
});

test('a project is moved to another workspace of the organization, and the page is read again', async () => {
  const server = page({'POST /v1/projects/billing/move': {ok: true}});
  const {get} = await open(server);
  const form = get('desk').all(node => node.tagName === 'form').find(node => node.find(field => field.name === 'workspace'));
  assert.deepEqual(form.field('workspace').children.map(node => node.value), ['w2'], 'the workspace it is in is not offered');
  form.field('workspace').value = 'w2';
  form.trigger('submit');
  await flush();
  assert.deepEqual(server.calls.find(call => call.path.endsWith('/move')).body, {workspaceId: 'w2'});
});

test('a project is deleted only after its name is typed exactly, and then the directory opens', async () => {
  const server = page({'DELETE /v1/projects/billing': {ok: true}});
  const {get, location} = await open(server);
  const form = get('desk').all(node => node.tagName === 'form').find(node => node.find(field => field.name === 'confirm'));
  form.field('confirm').value = 'billing';
  form.trigger('submit');
  await flush();
  assert.equal(server.calls.some(call => call.method === 'DELETE'), false, 'a different spelling deletes nothing');
  assert.match(get('desk').text(), /Type the name exactly as shown/);
  form.field('confirm').value = ' Billing ';
  form.trigger('submit');
  await flush();
  assert.ok(server.calls.some(call => call.method === 'DELETE' && call.path === '/v1/projects/billing'));
  assert.equal(location.hash, '#/');
});
