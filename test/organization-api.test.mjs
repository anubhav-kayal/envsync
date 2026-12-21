import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createOrganizationApi} from '../src/server/organization-api.mjs';
import {AddressInUse, OwnedLimit} from '../src/server/organizations.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

/** A server over fake data. `calls` records what reached the data layer. */
function serve(data = {}, people = {}) {
  const calls = [];
  const record = name => async (...args) => {
    calls.push([name, ...args]);
    return data[name]?.(...args);
  };
  const organizations = createOrganizationApi({
    data: /** @type {any} */ ({list: record('list'), get: record('get'), create: record('create'), update: record('update'), transfer: record('transfer'), remove: record('remove')}),
    members: /** @type {any} */ ({list: async (...args) => { calls.push(['members', ...args]); return people.list?.(...args); }, setRole: async (...args) => { calls.push(['setRole', ...args]); return people.setRole?.(...args); },
      remove: async (...args) => { calls.push(['remove', ...args]); return people.remove?.(...args); }, leave: async (...args) => { calls.push(['leave', ...args]); return people.leave?.(...args); },
      resetFactors: async (...args) => { calls.push(['reset', ...args]); return people.resetFactors?.(...args); }}),
    sessions: {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()}
      : token === 'o'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date(Date.now() - 3600000)} : null},
    origin,
  });
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, {body, headers = {}} = {}) => new Promise(resolve => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {method, url, headers});
    server.emit('request', request, {
      writeHead(status) { this.status = status; },
      end(text) { resolve({status: this.status, body: text ? JSON.parse(text) : null}); },
    });
  });
  const change = (method, url, body) => send(method, url, {body, headers: {cookie, origin, 'content-type': 'application/json'}});
  return {calls, send, change, read: url => send('GET', url, {headers: {cookie}})};
}

test('every organization route needs a signed-in person, and every change the exact origin first', async () => {
  const {send, calls} = serve();
  assert.equal((await send('GET', '/v1/organizations')).status, 401);
  assert.equal((await send('POST', '/v1/organizations', {body: {name: 'A'}, headers: {cookie, 'content-type': 'application/json'}})).body.code, 'origin');
  assert.equal((await send('POST', '/v1/organizations', {body: {name: 'A'}, headers: {cookie, origin: 'https://evil.invalid', 'content-type': 'application/json'}})).status, 403);
  assert.equal((await send('PATCH', '/v1/organizations/o1', {body: {name: 'A'}, headers: {cookie, origin, 'content-type': 'text/plain'}})).status, 415);
  assert.deepEqual(calls, []);
});

test('listing and reading go through the person, and a stranger gets the same 404 as a missing one', async () => {
  const {read, calls} = serve({list: async () => [{id: 'o1'}], get: async (_user, id) => id === 'o1' ? {id} : null});
  assert.deepEqual((await read('/v1/organizations')).body, {items: [{id: 'o1'}]});
  assert.deepEqual(calls[0], ['list', 'u1']);
  assert.equal((await read('/v1/organizations/o1')).status, 200);
  assert.equal((await read('/v1/organizations/o2')).status, 404);
});

test('creating checks the name and address, and suggests an address from the name', async () => {
  const {change, calls} = serve({create: async (_user, input) => ({id: 'o1', ...input})});
  assert.equal((await change('POST', '/v1/organizations', {name: ''})).body.code, 'name');
  assert.equal((await change('POST', '/v1/organizations', {name: 'x\u0007'})).body.code, 'name');
  assert.equal((await change('POST', '/v1/organizations', {name: 'Ok', address: 'Not Valid!'})).body.code, 'address');
  assert.equal((await change('POST', '/v1/organizations', {name: '!!!'})).body.code, 'address', 'nothing usable to suggest');
  const made = await change('POST', '/v1/organizations', {name: 'Acme Payments'});
  assert.equal(made.status, 201);
  assert.equal(made.body.address, 'acme-payments');
  assert.equal((await change('POST', '/v1/organizations', {name: 'Acme', address: ' ACME '})).body.address, 'acme');
  assert.deepEqual(calls.map(call => call[0]), ['create', 'create']);
});

test('a taken address and the ownership limit are conflicts', async () => {
  const taken = serve({create: async () => { throw new AddressInUse(); }, update: async () => { throw new AddressInUse(); }});
  assert.equal((await taken.change('POST', '/v1/organizations', {name: 'A'})).body.code, 'address_taken');
  assert.equal((await taken.change('PATCH', '/v1/organizations/o1', {address: 'a'})).body.code, 'address_taken');
  const limited = serve({create: async () => { throw new OwnedLimit(); }});
  assert.equal((await limited.change('POST', '/v1/organizations', {name: 'A'})).body.code, 'organization_limit');
});

test('editing answers 404 to a stranger, 403 to a member who may not, and nothing is changed by a bad request', async () => {
  const outcomes = {o1: 'allow', o2: 'forbid', o3: 'hide'};
  const {change, calls} = serve({update: async (_user, id) => ({decision: outcomes[id]}), get: async (_user, id) => ({id})});
  assert.equal((await change('PATCH', '/v1/organizations/o1', {name: 'New'})).status, 200);
  assert.equal((await change('PATCH', '/v1/organizations/o2', {name: 'New'})).status, 403);
  assert.equal((await change('PATCH', '/v1/organizations/o3', {name: 'New'})).status, 404);
  const before = calls.length;
  assert.equal((await change('PATCH', '/v1/organizations/o1', {})).body.code, 'body');
  assert.equal((await change('PATCH', '/v1/organizations/o1', {name: 5})).body.code, 'name');
  assert.equal(calls.length, before);
});

test('other methods and other paths are left alone', async () => {
  const {change, send} = serve();
  assert.equal((await change('DELETE', '/v1/organizations')).status, 405);
  assert.equal((await send('GET', '/v1/organizations-other')).status, 404);
  assert.equal((await send('GET', '/v1/organizations/o1/unknown', {headers: {cookie}})).status, 404);
});

test('transferring needs a recent sign-in, a named member and the owner role', async () => {
  const outcomes = {o1: {decision: 'allow'}, o2: {decision: 'forbid'}, o3: {decision: 'hide'}, o4: {problem: 'target'}};
  const {change, send, calls} = serve({transfer: async (_user, id) => outcomes[id], get: async (_user, id) => ({id})});
  const old = await send('POST', '/v1/organizations/o1/transfer', {body: {userId: 'u2'}, headers: {cookie: sessionCookieName + '=' + 'o'.repeat(30), origin, 'content-type': 'application/json'}});
  assert.deepEqual([old.status, old.body.code], [403, 'recent_signin']);
  assert.deepEqual(calls, []);
  assert.equal((await change('POST', '/v1/organizations/o1/transfer', {})).body.code, 'target');
  assert.equal((await change('POST', '/v1/organizations/o1/transfer', {userId: 7})).body.code, 'target');
  assert.equal((await change('POST', '/v1/organizations/o1/transfer', {userId: 'u2'})).status, 200);
  assert.equal((await change('POST', '/v1/organizations/o2/transfer', {userId: 'u2'})).status, 403);
  assert.equal((await change('POST', '/v1/organizations/o3/transfer', {userId: 'u2'})).status, 404);
  assert.equal((await change('POST', '/v1/organizations/o4/transfer', {userId: 'u2'})).body.code, 'target');
});

test('the member list is for administrators, and a stranger is told nothing exists', async () => {
  const outcomes = {o1: {decision: 'allow', items: [{userId: 'u1'}]}, o2: {decision: 'forbid'}, o3: {decision: 'hide'}};
  const {read} = serve({}, {list: async (_user, id) => outcomes[id]});
  assert.deepEqual((await read('/v1/organizations/o1/members')).body, {items: [{userId: 'u1'}]});
  assert.equal((await read('/v1/organizations/o2/members')).status, 403);
  assert.equal((await read('/v1/organizations/o3/members')).status, 404);
});

test('changing a role names only administrator or member, and every refusal has its own answer', async () => {
  const outcomes = {a: {decision: 'allow'}, b: {decision: 'forbid'}, c: {decision: 'hide'}, d: {problem: 'owner'}, e: {problem: 'target'}, f: {problem: 'self'}};
  const {change, calls} = serve({}, {setRole: async (_user, _org, target) => outcomes[target]});
  const patch = (target, role = 'member') => change('PATCH', '/v1/organizations/o1/members/' + target, {role});
  assert.equal((await patch('a')).status, 200);
  assert.equal((await patch('b')).status, 403);
  assert.equal((await patch('c')).status, 404);
  assert.deepEqual([(await patch('d')).body.code, (await patch('e')).status, (await patch('f')).body.code], ['owner', 404, 'self']);
  const before = calls.length;
  for (const role of ['owner', 'viewer', null, 5]) assert.equal((await patch('a', role)).body.code, 'role');
  assert.equal(calls.length, before, 'a bad role never reaches the data layer');
  assert.deepEqual(calls[0], ['setRole', 'u1', 'o1', 'a', 'member', null]);
});

test('removing and leaving answer like any other change, and carry no body', async () => {
  const {send, calls} = serve({}, {remove: async () => ({decision: 'allow'}), leave: async () => ({problem: 'owner'})});
  const headers = {cookie, origin};
  assert.equal((await send('DELETE', '/v1/organizations/o1/members/u2', {headers})).status, 200);
  assert.equal((await send('POST', '/v1/organizations/o1/leave', {headers})).body.code, 'owner');
  assert.equal((await send('DELETE', '/v1/organizations/o1/members/u2', {headers: {cookie}})).status, 403, 'the origin is still checked');
  assert.deepEqual(calls.map(call => call[0]), ['remove', 'leave']);
});

test('a removal can take the service keys the person made, and says how many went', async () => {
  const {send, calls} = serve({}, {remove: async (_user, _org, _target, _from, options) => options.revokeKeys ? {decision: 'allow', revoked: 2} : {decision: 'allow'}});
  const headers = {cookie, origin};
  assert.deepEqual((await send('DELETE', '/v1/organizations/o1/members/u2', {headers})).body, {ok: true});
  assert.deepEqual((await send('DELETE', '/v1/organizations/o1/members/u2?revokeKeys=true', {headers})).body, {ok: true, revokedKeys: 2});
  assert.deepEqual(calls.map(call => call[5]), [{revokeKeys: false}, {revokeKeys: true}]);
});

test('deleting an organization needs a recent sign-in and the owner role, and answers like any other change', async () => {
  const outcomes = {o1: {decision: 'allow'}, o2: {decision: 'forbid'}, o3: {decision: 'hide'}};
  const {send, change, calls} = serve({remove: async (_user, id) => outcomes[id]});
  const old = await send('DELETE', '/v1/organizations/o1', {headers: {cookie: sessionCookieName + '=' + 'o'.repeat(30), origin}});
  assert.deepEqual([old.status, old.body.code], [403, 'recent_signin']);
  assert.deepEqual(calls, []);
  assert.equal((await send('DELETE', '/v1/organizations/o1', {headers: {cookie}})).body.code, 'origin');
  assert.equal((await send('DELETE', '/v1/organizations/o1', {headers: {cookie, origin}})).status, 200);
  assert.equal((await send('DELETE', '/v1/organizations/o2', {headers: {cookie, origin}})).status, 403);
  assert.equal((await send('DELETE', '/v1/organizations/o3', {headers: {cookie, origin}})).status, 404);
  assert.deepEqual(calls.map(call => call[0]), ['remove', 'remove', 'remove']);
});

test('the second-factor rule is changed by PATCH with a true or false, and an owner without a factor is told to set one up first', async () => {
  const {change, calls} = serve({update: async (_user, id) => id === 'o1' ? {decision: 'allow'} : id === 'o2' ? {decision: 'forbid'} : {problem: 'owner_factor'}, get: async (_user, id) => ({id, requireSecondFactor: true})});
  const allowed = await change('PATCH', '/v1/organizations/o1', {requireSecondFactor: true});
  assert.deepEqual([allowed.status, allowed.body.requireSecondFactor], [200, true]);
  assert.deepEqual(calls[0], ['update', 'u1', 'o1', {requireSecondFactor: true}, null]);
  assert.equal((await change('PATCH', '/v1/organizations/o2', {requireSecondFactor: false})).status, 403);
  const early = await change('PATCH', '/v1/organizations/o3', {requireSecondFactor: true});
  assert.deepEqual([early.status, early.body.code], [409, 'owner_needs_factor']);
  const before = calls.length;
  assert.equal((await change('PATCH', '/v1/organizations/o1', {requireSecondFactor: 'yes'})).body.code, 'rule');
  assert.equal(calls.length, before);
});

test('resetting a member\'s factors answers by what the data says, in words, and counts against its own tight limit', async () => {
  const results = {ok: {decision: 'allow'}, other: {problem: 'elsewhere'}, none: {problem: 'none'}, self: {problem: 'self'}, stranger: {decision: 'hide'}, admin: {decision: 'forbid'}};
  const {change, calls} = serve({}, {resetFactors: async (_user, _org, target) => results[target]});
  const reset = target => change('POST', '/v1/organizations/o1/members/' + target + '/reset-factors');
  assert.deepEqual((await reset('ok')).body, {ok: true});
  assert.deepEqual(calls.at(-1), ['reset', 'u1', 'o1', 'ok', null]);
  const other = await reset('other');
  assert.deepEqual([other.status, other.body.code], [409, 'elsewhere']);
  assert.match(other.body.title, /only an operator/);
  assert.equal((await reset('none')).body.code, 'no_factor');
  assert.equal((await reset('self')).body.code, 'self');
  assert.equal((await reset('stranger')).status, 404);
  assert.equal((await reset('admin')).status, 403);
});
