import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

test('scan ingestion enforces project role and stores only declared metadata', async t => {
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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/projects/billing/scans';
  const post = token => fetch(url, {
    method: 'POST',
    headers: {authorization: 'Bearer ' + token, 'idempotency-key': '24a5fb33-3666-4d73-8dd1-81f5e46e30e8'},
    body: JSON.stringify({version: 1, revision: 'a'.repeat(40), findings: [], checks: [], value: 'discard-me'}),
  });
  assert.equal((await post(reader)).status, 401);
  assert.equal((await post(writer)).status, 201);
  assert.deepEqual(stored.report, {version: 1, revision: 'a'.repeat(40), findings: [], checks: []});
});
