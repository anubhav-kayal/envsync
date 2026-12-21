import assert from 'node:assert/strict';
import test from 'node:test';
import {EnvSyncError} from '../src/errors.mjs';
import {environmentUrl, readValues} from '../src/vault-client.mjs';
import {entryBytes, maxEnvironmentBytes, maxResponseBytes} from '../src/vault-limits.mjs';

const where = {address: 'https://envsync.example.invalid', project: 'billing', environment: 'production', key: 'esk1_' + 'a'.repeat(43)};
const canary = 'canary-' + 'q7f3k9x2m1p5';

/** An environment as full as the server allows: the JSON of its names and values is exactly the limit. */
function fullEnvironment() {
  const values = {};
  let used = 1;
  for (let index = 0; used + entryBytes('KEY_' + index, 'x'.repeat(32768)) <= maxEnvironmentBytes; index++) {
    values['KEY_' + index] = 'x'.repeat(32768);
    used += entryBytes('KEY_' + index, values['KEY_' + index]);
  }
  const last = 'LAST';
  const fill = maxEnvironmentBytes - used - entryBytes(last, '');
  values[last] = 'y'.repeat(fill);
  return values;
}

test('values are read from the environment\'s own route with the key as a bearer, in entry order', async () => {
  let seen;
  const result = await readValues(where, async (url, options) => {
    seen = {url: url.href, authorization: options.headers.authorization, redirect: options.redirect};
    return Response.json({revision: 7, values: {B_SECOND: 'two', A_FIRST: canary, 'with.dot': ''}});
  });
  assert.deepEqual(seen, {url: 'https://envsync.example.invalid/v1/projects/billing/environments/production/values?format=json', authorization: 'Bearer ' + where.key, redirect: 'error'});
  assert.deepEqual(result, {revision: 7, entries: [['B_SECOND', 'two'], ['A_FIRST', canary], ['with.dot', '']]});
});

test('an environment at the size limit is accepted, and one over what the limit allows is refused', async () => {
  const values = fullEnvironment();
  const body = JSON.stringify({revision: 3, values});
  assert.equal(Buffer.byteLength(JSON.stringify(values)), maxEnvironmentBytes);
  assert(Buffer.byteLength(body) <= maxResponseBytes);
  const result = await readValues(where, async () => new Response(body));
  assert.equal(result.entries.length, Object.keys(values).length);
  await assert.rejects(readValues(where, async () => new Response(JSON.stringify({revision: 1, values: {BIG: 'z'.repeat(maxResponseBytes)}}))), /more than an environment can hold/);
});

test('every refusal is a fixed message, and none carries a value from the answer', async () => {
  const answers = [
    new Response('not json ' + canary),
    Response.json({revision: 1, values: {OK: 5, [canary]: canary}}),
    Response.json({revision: 'x', values: {}}),
    Response.json([canary]),
    new Response(canary, {status: 400}),
    new Response(canary, {status: 401}),
    new Response(canary, {status: 403}),
    new Response(canary, {status: 404}),
    new Response(canary, {status: 429}),
    new Response(canary, {status: 500}),
  ];
  for (const answer of answers) {
    await assert.rejects(readValues(where, async () => answer), error => error instanceof EnvSyncError && !error.message.includes(canary));
  }
  await assert.rejects(readValues(where, async () => { throw new Error(canary); }), error => error instanceof EnvSyncError && !error.message.includes(canary));
});

test('the address, project, environment and key are checked before anything is sent', () => {
  const refuse = changed => assert.throws(() => environmentUrl({...where, ...changed}), EnvSyncError);
  refuse({key: ''});
  refuse({project: '../x'});
  refuse({project: undefined});
  refuse({environment: 'Production'});
  refuse({environment: 'a/b'});
  refuse({address: 'http://envsync.example.invalid'});
  assert.equal(environmentUrl({...where, address: 'http://127.0.0.1:8080'}, '/inventory?scope=web').href, 'http://127.0.0.1:8080/v1/projects/billing/environments/production/inventory?scope=web');
});
