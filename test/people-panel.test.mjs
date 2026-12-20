import assert from 'node:assert/strict';
import test from 'node:test';
import {flush, launch, problem} from '../test-support/dom-stub.mjs';
import {acme, signedIn} from '../test-support/signed-in-page.mjs';
import {canManage} from '../src/server/web/people.js';

const members = [
  {userId: 'u1', name: 'Ann Example', email: 'ann@example.test', role: 'owner'},
  {userId: 'u2', name: 'Bob Sample', email: 'bob@example.test', role: 'administrator'},
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member'},
];
const page = (extra = {}, org = acme) => signedIn({'GET /v1/organizations': {items: [org]}, 'GET /v1/organizations/o1/members': {items: members}, ...extra});
const open = async server => {
  const shown = await launch(server.request, {hash: '#/org/acme/people'});
  await flush();
  return shown;
};
const row = (get, id) => get('desk').find(node => node.getAttribute('data-member') === id);

test('who may change or remove whom follows the role table', () => {
  assert.equal(canManage('owner', 'administrator'), true);
  assert.equal(canManage('owner', 'owner'), false);
  assert.equal(canManage('administrator', 'member'), true);
  assert.equal(canManage('administrator', 'administrator'), false);
  assert.equal(canManage('member', 'member'), false);
});

test('the owner sees every member with a role badge, and search narrows the list', async () => {
  const {get} = await open(page());
  const text = get('desk').text();
  assert.match(text, /People · Acme Sample/);
  assert.match(text, /Ann Example[\s\S]*◆\s*Owner/);
  assert.match(text, /Cy Sample[\s\S]*◆\s*Member/);
  const search = get('desk').field('search');
  search.value = 'BOB@';
  search.trigger('input');
  assert.deepEqual(['u1', 'u2', 'u3'].map(id => row(get, id).hidden), [true, false, true]);
  search.value = 'nobody';
  search.trigger('input');
  assert.match(get('desk').find(node => node.getAttribute('role') === 'status').text(), /Nobody matches/);
});

test('removing a member asks again first, then removes and reloads the list', async () => {
  const server = page({'DELETE /v1/organizations/o1/members/u3': {ok: true}});
  const {get} = await open(server);
  row(get, 'u3').action(/^Remove$/).trigger('click');
  assert.equal(server.calls.some(call => call.method === 'DELETE'), false, 'one click removes nobody');
  assert.match(row(get, 'u3').text(), /Remove Cy Sample\?/);
  row(get, 'u3').action(/Keep/).trigger('click');
  assert.ok(row(get, 'u3').action(/^Remove$/));
  row(get, 'u3').action(/^Remove$/).trigger('click');
  row(get, 'u3').action(/Yes, remove/).trigger('click');
  await flush();
  assert.equal(server.calls.filter(call => call.path === '/v1/organizations/o1/members').length, 2, 'the list is read again');
});

test('an administrator may change only ordinary members, and cannot hand over ownership', async () => {
  const {get} = await open(page({}, {...acme, role: 'administrator'}));
  assert.equal(row(get, 'u1').all(node => node.tagName === 'button').length, 0);
  assert.equal(row(get, 'u2').all(node => node.tagName === 'button').length, 0);
  assert.deepEqual(row(get, 'u3').all(node => node.tagName === 'button').map(node => node.text()), ['Make administrator', 'Remove']);
});

test('a role change is sent, and the server refusing says why in words', async () => {
  const server = page({'PATCH /v1/organizations/o1/members/u3': problem(403, 'You do not have permission to do this', 'forbidden')});
  const {get} = await open(server);
  row(get, 'u3').action(/Make administrator/).trigger('click');
  await flush();
  assert.deepEqual(server.calls.find(call => call.method === 'PATCH').body, {role: 'administrator'});
  assert.match(get('desk').text(), /Problem\.\s+You do not have permission/);
});

test('handing over ownership needs a recent sign-in, asks for the password, then repeats', async () => {
  let recent = false;
  const server = page({
    'POST /v1/organizations/o1/transfer': () => recent ? {id: 'o1'} : problem(403, 'Sign in again', 'recent_signin'),
    'POST /v1/me/reauth': () => { recent = true; return {ok: true}; },
  });
  const {get} = await open(server);
  row(get, 'u3').action(/Make owner/).trigger('click');
  row(get, 'u3').action(/Yes, transfer/).trigger('click');
  await flush();
  assert.match(get('desk').text(), /Confirm it is you first/);
  const form = get('desk').all(node => node.tagName === 'form').find(node => node.find(field => field.name === 'confirm'));
  form.field('confirm').value = 'a synthetic passphrase 1';
  form.trigger('submit');
  await flush();
  await flush();
  assert.deepEqual(server.calls.filter(call => call.path.endsWith('/transfer')).map(call => call.body), [{userId: 'u3'}, {userId: 'u3'}]);
});

test('an ordinary member sees no list, only how to leave, and the owner cannot leave', async () => {
  const server = page({'POST /v1/organizations/o1/leave': {ok: true}}, {...acme, role: 'member'});
  const {get, location} = await open(server);
  assert.match(get('desk').text(), /Only administrators see who else/);
  assert.equal(server.calls.some(call => call.path.endsWith('/members')), false);
  get('desk').action(/Leave this organization/).trigger('click');
  get('desk').action(/Yes, leave/).trigger('click');
  await flush();
  assert.equal(location.hash, '#/');
  const owner = await open(page());
  assert.match(owner.get('desk').text(), /Hand it to someone else before you leave/);
});

test('an organization that is not yours looks the same as one that does not exist', async () => {
  const shown = await launch(page().request, {hash: '#/org/nowhere/people'});
  await flush();
  assert.match(shown.get('desk').text(), /does not exist, or you are not in it/);
});
