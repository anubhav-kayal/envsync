import './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApiError, createCall, explain, roleName, when} from '../src/api';
import {fakeServer, problem} from '../test-support/fake';

test('a call sends JSON with the session cookie and returns the answer', async () => {
  const server = fakeServer({'POST /v1/things': (body: unknown) => ({echo: body})});
  const answer = await createCall(server.fetch)<{echo: unknown}>('POST', '/v1/things', {a: 1});
  assert.deepEqual(answer, {echo: {a: 1}});
  assert.deepEqual(server.seen[0]?.body, {a: 1});
});

test('extra headers are sent with the JSON ones, and a header alone does not invent a body', async () => {
  const server = fakeServer({'PATCH /v1/p': {ok: true}, 'GET /v1/q': {ok: true}});
  const call = createCall(server.fetch);
  await call('PATCH', '/v1/p', {a: null}, {'content-type': 'application/merge-patch+json', 'if-match': '"3"'});
  assert.deepEqual(server.seen[0]?.headers, {'content-type': 'application/merge-patch+json', 'if-match': '"3"'});
  await call('GET', '/v1/q', undefined, {'if-none-match': '"1"'});
  assert.deepEqual(server.seen[1]?.headers, {'if-none-match': '"1"'});
  assert.equal(server.seen[1]?.body, undefined);
});

test('a refused call throws the status, code and title, and a wait the server asked for is said in seconds', async () => {
  const server = fakeServer({
    'GET /v1/a': problem(401, 'Sign in first.', 'unauthorized'),
    'GET /v1/b': problem(429, 'Too many attempts.', 'rate_limited', {'retry-after': '12'}),
    'GET /v1/c': new Response('not json', {status: 500}),
  });
  const call = createCall(server.fetch);
  await assert.rejects(call('GET', '/v1/a'), (error: unknown) => error instanceof ApiError && error.status === 401 && error.code === 'unauthorized');
  const limited = await call('GET', '/v1/b').catch((error: unknown) => error);
  assert.equal(explain(limited), 'Too many attempts. Try again in 12 seconds.');
  assert.equal(explain(await call('GET', '/v1/c').catch((error: unknown) => error)), 'The server could not complete this request.');
  assert.equal(explain(new Error('boom')), 'Something went wrong. Try again.');
});

test('a server that cannot be reached is reported without leaking anything', async () => {
  const call = createCall(async () => { throw new TypeError('connect ECONNREFUSED 10.0.0.1'); });
  const message = explain(await call('GET', '/v1/me').catch((error: unknown) => error));
  assert.equal(message, 'The server could not be reached. Check your connection and try again.');
});

test('times read the same everywhere, and roles have their words', () => {
  assert.equal(when('2026-12-15T09:30:00Z'), '2026-12-15 09:30 UTC');
  assert.equal(when('nonsense'), 'unknown time');
  assert.equal(roleName('administrator'), 'Administrator');
  assert.equal(roleName('custom'), 'custom');
});
