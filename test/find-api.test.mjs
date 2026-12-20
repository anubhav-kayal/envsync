import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {createFindApi} from '../src/server/find.mjs';
import {memoryLimits} from '../src/server/limits.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

function serve(limits) {
  const searched = [];
  const data = {find: async (user, name) => { searched.push([user, name]); return {items: [], truncated: false}; }};
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null};
  const organizations = createFindApi({data: /** @type {any} */ (data), sessions, origin, limits});
  const server = application({projects: new Map(), store: {}, organizations});
  const get = (url, headers = {cookie}) => new Promise(resolve => {
    const request = Object.assign(Readable.from([]), {method: 'GET', url, headers});
    server.emit('request', request, {writeHead(status, head) { this.status = status; this.head = head; }, end(text) { resolve({status: this.status, head: this.head, body: JSON.parse(text)}); }});
  });
  return {get, searched};
}

test('find needs a signed-in person and a plain search, and passes the person to the search', async () => {
  const {get, searched} = serve();
  assert.equal((await get('/v1/find?q=PORT', {})).status, 401);
  for (const bad of ['/v1/find', '/v1/find?q=', '/v1/find?q=a%20b', '/v1/find?q=' + 'a'.repeat(101)]) {
    const answer = await get(bad);
    assert.deepEqual([answer.status, answer.body.code], [400, 'query'], bad);
  }
  assert.deepEqual(searched, []);
  assert.equal((await get('/v1/find?q=PORT')).status, 200);
  assert.deepEqual(searched, [['u1', 'PORT']]);
});

test('searches are limited per person, and the refusal says when to try again', async () => {
  const {get} = serve(memoryLimits());
  let last;
  for (let count = 0; count < 122; count++) last = await get('/v1/find?q=PORT');
  assert.equal(last.status, 429);
  assert.ok(Number(last.head['retry-after']) > 0);
});
