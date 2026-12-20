import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

const reader = 'r'.repeat(32);
const writer = 'w'.repeat(32);

function serve(accepted) {
  const asked = [];
  const server = application({
    projects: new Map([['billing', {reader, writer}]]),
    store: {list: async () => [], getPolicy: async () => null},
    accounts: {route: async () => false, origin: 'https://envsync.example.invalid', userOf: async () => null},
    directory: {roleOf: async () => null, acceptsFileCredentials: async project => { asked.push(project); return accepted(project); }},
  });
  const get = token => new Promise(resolve => {
    server.emit('request', Object.assign(Readable.from([]), {method: 'GET', url: '/v1/projects/billing/scans', headers: {authorization: 'Bearer ' + token}}), {
      writeHead(status) { this.status = status; },
      end() { resolve(this.status); },
    });
  });
  return {get, asked};
}

test('file credentials open a project the directory still holds, and are refused once it was deleted', async () => {
  const live = serve(() => true);
  assert.equal(await live.get(reader), 200);
  assert.deepEqual(live.asked, ['billing']);
  const gone = serve(() => false);
  assert.equal(await gone.get(reader), 401, 'the same answer as for a wrong credential');
  assert.equal(await gone.get(writer), 401);
  assert.equal(await gone.get('x'.repeat(32)), 401);
});

test('a wrong credential never asks the directory', async () => {
  const {get, asked} = serve(() => true);
  assert.equal(await get('x'.repeat(32)), 401);
  assert.deepEqual(asked, []);
});
