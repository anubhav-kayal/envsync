import assert from 'node:assert/strict';
import test from 'node:test';
import {flush, launch, problem} from '../test-support/dom-stub.mjs';
import {acme, signedIn} from '../test-support/signed-in-page.mjs';

const everyone = [
  {userId: 'u1', name: 'Ann Example', email: 'ann@example.test', role: 'owner'},
  {userId: 'u2', name: 'Bob Sample', email: 'bob@example.test', role: 'administrator'},
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member'},
  {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'member'},
];
const page = (extra = {}, org = acme) => signedIn({
  'GET /v1/organizations': {items: [org]},
  'GET /v1/organizations/o1/members': {items: everyone},
  'GET /v1/workspaces/w1/members': {items: [{userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'consumer'}]},
  'GET /v1/workspaces/w2/members': {items: []},
  ...extra,
}, [org]);
const open = async server => {
  const shown = await launch(server.request, {hash: '#/org/acme/people'});
  await flush();
  await flush();
  return shown;
};
const member = (get, id) => get('desk').find(node => node.getAttribute('data-workspace-member') === id);

test('each workspace lists its people with their role, and ordinary members who are not in it can be added', async () => {
  const {get} = await open(page());
  const text = get('desk').text();
  assert.match(text, /Workspaces/);
  assert.match(text, /Payments[\s\S]*Cy Sample[\s\S]*Consumer[\s\S]*Platform[\s\S]*No ordinary member is listed here yet/);
  const adder = get('desk').all(node => node.tagName === 'form').find(node => node.field('person'));
  const people = adder.all(node => node.tagName === 'option').map(node => node.text());
  assert.deepEqual(people.slice(0, 1), ['Di Sample'], 'Cy is in the first workspace already; owner and administrator are never offered');
  assert.ok(!people.slice(0, 1).includes('Bob Sample'));
});

test('adding someone sends their role for that workspace and draws it again', async () => {
  let listed = [];
  const server = page({
    'GET /v1/workspaces/w2/members': () => ({items: listed}),
    'PUT /v1/workspaces/w2/members/u4': () => { listed = [{userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'maintainer'}]; return {ok: true}; },
  });
  const {get} = await open(server);
  const forms = get('desk').all(node => node.tagName === 'form' && node.field('person'));
  const second = forms[1];
  second.field('person').value = 'u4';
  second.field('role').value = 'maintainer';
  second.trigger('submit');
  await flush();
  await flush();
  const put = server.calls.find(call => call.method === 'PUT');
  assert.deepEqual([put.path, put.body], ['/v1/workspaces/w2/members/u4', {role: 'maintainer'}]);
  assert.match(get('desk').text(), /Platform[\s\S]*Di Sample[\s\S]*Maintainer/);
});

test('a role is changed and a person taken out through the workspace routes', async () => {
  const server = page({'PUT /v1/workspaces/w1/members/u3': {ok: true}, 'DELETE /v1/workspaces/w1/members/u3': {ok: true}});
  const {get} = await open(server);
  const row = member(get, 'u3');
  row.field('role').value = 'viewer';
  row.action(/Change role/).trigger('click');
  await flush();
  assert.deepEqual(server.calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]), [['/v1/workspaces/w1/members/u3', {role: 'viewer'}]]);
  member(get, 'u3').action(/Remove/).trigger('click');
  await flush();
  assert.ok(server.calls.some(call => call.method === 'DELETE' && call.path === '/v1/workspaces/w1/members/u3'));
});

test('a refused change is said in place and nothing else on the page is lost', async () => {
  const server = page({'DELETE /v1/workspaces/w1/members/u3': problem(403, 'You do not have permission to do this', 'forbidden')});
  const {get} = await open(server);
  member(get, 'u3').action(/Remove/).trigger('click');
  await flush();
  assert.match(get('desk').text(), /Problem\.\s+You do not have permission/);
  assert.ok(member(get, 'u3'), 'the person is still listed');
});

test('an ordinary member sees no workspace controls', async () => {
  const server = page({}, {...acme, role: 'member'});
  const {get} = await open(server);
  assert.doesNotMatch(get('desk').text(), /Workspaces/);
  assert.equal(server.calls.filter(call => call.path.startsWith('/v1/workspaces/')).length, 0);
});
