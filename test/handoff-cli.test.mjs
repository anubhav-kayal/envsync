import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {accessKey, runCli} from './lib/vault-stub.mjs';

const canary = 'canary-' + 'v3j8c1z6e4';

/** A stand-in server that keeps handoffs in memory, answers as the real routes do, and records every request it gets. */
async function startHandoffStub() {
  const requests = [];
  const store = new Map();
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    requests.push({method: request.method, path: request.url, headers: request.headers, text});
    const send = (status, body) => { response.writeHead(status, {'content-type': 'application/json'}); response.end(JSON.stringify(body)); };
    const body = text ? JSON.parse(text) : {};
    if (request.url === '/v1/handoffs' && request.method === 'POST') {
      if (request.headers.authorization !== 'Bearer ' + accessKey) return send(401, {code: 'signin'});
      const token = 'hand-' + 'T'.repeat(22);
      store.set(token, {payload: body.payload, singleOpen: body.singleOpen, opened: false, lifetime: body.lifetime});
      return send(201, {id: 'x', token, expiresAt: new Date(Date.now() + body.lifetime * 1000).toISOString(), singleOpen: body.singleOpen});
    }
    if (request.url === '/v1/handoffs/open' && request.method === 'POST') {
      const found = store.get(body.token);
      if (!found) return send(404, {code: 'handoff_unknown'});
      if (found.opened) return send(410, {code: 'handoff_opened'});
      if (found.singleOpen) found.opened = true;
      return send(200, {payload: found.payload, expiresAt: new Date().toISOString()});
    }
    return send(404, {code: 'not_found'});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const {port} = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {address: 'http://127.0.0.1:' + port, requests, store, close: () => new Promise(resolve => { server.close(() => resolve(undefined)); server.closeAllConnections(); })};
}

async function withStub(work) {
  const stub = await startHandoffStub();
  const directory = mkdtempSync(join(tmpdir(), 'envsync-handoff-'));
  try {
    await work({stub, directory});
  } finally {
    await stub.close();
    rmSync(directory, {recursive: true, force: true});
  }
}
const env = {ENVSYNC_ACCESS_KEY: accessKey};

test('handoff create seals the text here, so the server receives neither the text nor the key, and open reads it back', async () => {
  await withStub(async ({stub, directory}) => {
    const file = join(directory, 'secret.txt');
    writeFileSync(file, 'DATABASE_URL=' + canary + '\n');
    const made = await runCli(['handoff', 'create', '--address', stub.address, '--file', file, '--lifetime', '30m'], {env});
    assert.equal(made.status, 0, made.stderr);
    const link = made.stdout.trim();
    const key = link.split('/').at(-1);
    assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/#\/handoff\/hand-T{22}\/[A-Za-z0-9_-]{43}$/);
    const everything = JSON.stringify(stub.requests.map(({path, text, headers}) => [path, text, {...headers, authorization: undefined}]));
    assert.equal(everything.includes(canary) || everything.includes(key), false, 'the server saw neither the text nor the key');
    assert.equal(stub.store.get('hand-' + 'T'.repeat(22)).lifetime, 1800);
    assert.equal(made.stderr.includes(canary) || made.stderr.includes(key), false);
    const opened = await runCli(['handoff', 'open'], {input: link + '\n'});
    assert.equal(opened.status, 0, opened.stderr);
    assert.equal(opened.stdout, 'DATABASE_URL=' + canary + '\n');
    const out = join(directory, 'got.txt');
    const second = await runCli(['handoff', 'open', '--out', out], {env: {ENVSYNC_HANDOFF_LINK: link}});
    assert.equal(second.status, 0, second.stderr);
    // Windows has no owner-only mode bits; there the file is still new and never overwritten.
    if (process.platform !== 'win32') assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.equal(readFileSync(out, 'utf8'), 'DATABASE_URL=' + canary + '\n');
    assert.equal((await runCli(['handoff', 'open', '--out', out], {env: {ENVSYNC_HANDOFF_LINK: link}})).status, 2, 'a file is never overwritten');
  });
});

test('handoff open says what happened to a link that is used up, unknown or damaged, and never prints the text or key', async () => {
  await withStub(async ({stub}) => {
    const made = await runCli(['handoff', 'create', '--address', stub.address, '--single-open'], {env, input: 'once ' + canary});
    const link = made.stdout.trim();
    assert.equal((await runCli(['handoff', 'open'], {input: link})).stdout, 'once ' + canary);
    const again = await runCli(['handoff', 'open'], {input: link});
    assert.equal(again.status, 2);
    assert.match(again.stderr, /opened already/);
    const wrongKey = link.replace(/[A-Za-z0-9_-]{43}$/, 'A'.repeat(43));
    stub.store.get('hand-' + 'T'.repeat(22)).opened = false;
    const damaged = await runCli(['handoff', 'open'], {input: wrongKey});
    assert.match(damaged.stderr, /could not be opened with this link/);
    assert.equal(damaged.stdout, '');
    const unknown = await runCli(['handoff', 'open'], {input: link.replace('T'.repeat(22), 'U'.repeat(22))});
    assert.match(unknown.stderr, /No handoff has this link/);
    for (const result of [again, damaged, unknown]) assert.equal(result.stderr.includes(canary) || result.stderr.includes(link.split('/').at(-1)), false);
  });
});

test('handoff create refuses what it cannot send, before anything is sent', async () => {
  await withStub(async ({stub}) => {
    const create = (input, ...extra) => runCli(['handoff', 'create', '--address', stub.address, ...extra], {env, input});
    assert.match((await create('x', '--lifetime', '1m')).stderr, /5m to 24h/);
    assert.match((await create('x', '--lifetime', '25h')).stderr, /5m to 24h/);
    assert.match((await create('')).stderr, /1 byte to 32 KiB/);
    assert.match((await create('x'.repeat(32769))).stderr, /1 byte to 32 KiB/);
    assert.match((await runCli(['handoff', 'create', '--address', stub.address], {input: 'x'})).stderr, /ENVSYNC_ACCESS_KEY/);
    assert.match((await runCli(['handoff', 'create', '--address', 'http://example.test'], {env, input: 'x'})).stderr, /HTTPS/);
    assert.match((await runCli(['handoff', 'frob'], {env})).stderr, /handoff create or handoff open/);
    assert.equal(stub.requests.length, 0);
  });
});
