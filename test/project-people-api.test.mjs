import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {memoryLimits} from '../src/server/limits.mjs';
import {metricRoute} from '../src/server/metrics.mjs';
import {createProjectPeopleApi} from '../src/server/project-people.mjs';
import {application} from '../src/server/server.mjs';
import {sessionCookieName} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.invalid';
const cookie = sessionCookieName + '=' + 'c'.repeat(30);

function serve(limits) {
  const asked = [];
  const data = {forPerson: async user => { asked.push(user); return {items: [{project: 'billing', names: ['Ola Owner'], count: 1}], truncated: false}; }};
  const sessions = {find: async token => token === 'c'.repeat(30) ? {userId: 'u1', authenticatedAt: new Date()} : null};
  const organizations = createProjectPeopleApi({data: /** @type {any} */ (data), sessions, origin, limits});
  const server = application({projects: new Map(), store: {}, organizations});
  const send = (method, url, headers = {cookie}) => new Promise(resolve => {
    const request = Object.assign(Readable.from([]), {method, url, headers});
    server.emit('request', request, {writeHead(status, head) { this.status = status; this.head = head; }, end(text) { resolve({status: this.status, head: this.head, body: JSON.parse(text)}); }});
  });
  return {send, asked};
}

test('project people need a signed-in person, read only for that person, and name only what the data layer returns', async () => {
  const {send, asked} = serve();
  assert.equal((await send('GET', '/v1/me/project-people', {})).status, 401);
  assert.deepEqual(asked, []);
  const answer = await send('GET', '/v1/me/project-people');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, {items: [{project: 'billing', names: ['Ola Owner'], count: 1}], truncated: false});
  assert.deepEqual(asked, ['u1']);
});

test('project people are limited per person, and counted as the directory route in metrics', async () => {
  const {send} = serve(memoryLimits());
  let last;
  for (let count = 0; count < 62; count++) last = await send('GET', '/v1/me/project-people');
  assert.equal(last.status, 429);
  assert.ok(Number(last.head['retry-after']) > 0);
  assert.equal(metricRoute('/v1/me/project-people'), 'directory_projects');
});
