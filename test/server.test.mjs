import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

test('scan ingestion enforces project role and stores only declared metadata', async () => {
  const reader = 'r'.repeat(32);
  const writer = 'w'.repeat(32);
  let stored;
  const server = application({
    projects: new Map([['billing', {reader, writer}]]),
    store: {
      async insert(project, id, report) {
        stored = {project, id, report};
        return {id};
      },
    },
  });
  const post = token => new Promise(resolve => {
    const body = JSON.stringify({version: 1, revision: 'a'.repeat(40), findings: [], checks: [], value: 'discard-me'});
    const request = Object.assign(Readable.from([Buffer.from(body)]), {
      method: 'POST', url: '/v1/projects/billing/scans',
      headers: {authorization: 'Bearer ' + token, 'idempotency-key': '24a5fb33-3666-4d73-8dd1-81f5e46e30e8'},
    });
    server.emit('request', request, {
      writeHead(status) { this.status = status; },
      end() { resolve(this.status); },
    });
  });
  assert.equal(await post(reader), 401);
  assert.equal(await post(writer), 201);
  assert.deepEqual(stored.report, {version: 1, revision: 'a'.repeat(40), findings: [], checks: []});
});
