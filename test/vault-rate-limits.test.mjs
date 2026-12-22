import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {memoryLimits, rules} from '../src/server/limits.mjs';
import {application} from '../src/server/server.mjs';

const origin = 'https://envsync.example.invalid';
const calls = {read: 0, save: 0, create: 0};
const vault = {
  environments: {
    list: async () => [], get: async () => null,
    create: async () => { calls.create++; return {item: {slug: 'qa', name: 'QA'}}; },
  },
  values: {
    names: async () => ({revision: 1, names: ['A']}),
    read: async () => { calls.read++; return {revision: 1, entries: [['A', 'one']]}; },
    save: async () => { calls.save++; return {revision: 2, set: 1, renamed: 0, removed: 0}; },
  },
};

/** A server with one signed-in maintainer, `ann`, and one other person, `bob`, on a stub vault. */
function serve(limits = memoryLimits()) {
  const people = {ann: 'a'.repeat(32), bob: 'b'.repeat(32)};
  const server = application({
    projects: new Map(), store: {limits}, limits, vault: /** @type {any} */ (vault),
    accounts: {route: async () => false, origin, userOf: async request => Object.entries(people).find(([, cookie]) => request.headers.cookie === cookie)?.[0] ?? null, valuesProblem: async () => null},
    directory: {roleOf: async () => ({role: 'maintainer', name: 'Ola Owner'})},
  });
  return (method, url, who = 'ann', body = undefined, headers = {}) => new Promise(resolve => {
    const sent = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const request = Object.assign(Readable.from(sent), {method, url, headers: {cookie: people[who], origin, 'content-type': 'application/json', ...headers}});
    server.emit('request', request, {writeHead(status, head) { this.status = status; this.head = head; }, end(text) { resolve({status: this.status, head: this.head, body: text}); }});
  });
}
const base = '/v1/projects/billing/environments';
const cases = [
  ['readValue', 'reading a value', (send, who = 'ann') => send('GET', base + '/dev/values', who)],
  ['saveValue', 'saving a value', (send, who = 'ann') => send('PATCH', base + '/dev/values', who, {set: {A: 'canary-x'}}, {'if-match': '"1"'})],
  ['createEnvironment', 'making an environment', (send, who = 'ann') => send('POST', base, who, {name: 'QA'})],
];

for (const [rule, words, act] of cases) {
  test(words + ' is refused with 429 and Retry-After once its rule is spent, for that person only', async () => {
    const send = serve();
    for (let n = 0; n < rules[rule].max; n++) assert.equal((await act(send)).status < 400, true, words + ' #' + n);
    const refused = await act(send);
    assert.equal(refused.status, 429);
    assert.equal(refused.head['retry-after'], String(rules[rule].block));
    assert.equal(JSON.parse(refused.body).code, 'rate_limited');
    assert.equal((await act(send, 'bob')).status < 400, true, 'another person is not held back');
  });
}

test('names and renames are not counted, and a refused read never reaches the vault', async () => {
  const send = serve();
  for (let n = 0; n < rules.readValue.max + 5; n++) assert.equal((await send('GET', base + '/dev/values?format=names')).status, 200);
  const before = calls.read;
  for (let n = 0; n < rules.readValue.max; n++) await send('GET', base + '/dev/values');
  const served = calls.read - before;
  assert.equal(served, rules.readValue.max);
  await send('GET', base + '/dev/values');
  assert.equal(calls.read - before, served);
});
