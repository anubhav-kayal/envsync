import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createAccounts} from '../src/server/accounts.mjs';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {memoryLimits} from '../src/server/limits.mjs';
import {createPasswordHasher} from '../src/server/passwords.mjs';
import {application} from '../src/server/server.mjs';

const origin = 'https://envsync.example.test';
const strong = 'correct horse battery';

/** One person with an authenticator whose only good code is "123456" and one recovery code, all in memory. */
async function running(extra = {}) {
  const hasher = createPasswordHasher({derive: async (password, salt, length) => createHash('sha256').update(String(password)).update(salt).digest().subarray(0, length)});
  const hash = await hasher.hash(strong);
  const sessions = new Map();
  const waiting = new Map();
  const spentCodes = new Set();
  const state = {totpUsed: false, recoveryLeft: 8, made: 0};
  const people = {
    async findByAddress(email) { return email === 'ola@example.test' ? {id: 'u1', name: 'Ola Owner', hash} : null; },
    async upgradeHash() { return false; },
  };
  const session = {
    async create(userId, details) { const token = 'session-' + sessions.size + '-'.padEnd(30, 'x'); sessions.set(token, {userId, ...details}); return token; },
    async end() {},
    async find(token) { const found = sessions.get(token); return found ? {userId: found.userId, digest: token, authenticatedAt: new Date()} : null; },
  };
  const factors = {
    hasFactor: async userId => userId === 'u1',
    secondStep: {
      async start(userId, {after}) { const token = 'wait-' + ++state.made + '-'.padEnd(30, 'y'); waiting.set(token, {userId, after}); return token; },
      async peek(token) { return waiting.get(token) ?? null; },
      async spend(token) { const found = waiting.get(token); waiting.delete(token); return found ?? null; },
    },
    totp: {async verify(userId, code) { if (code !== '123456' || state.totpUsed) return false; state.totpUsed = true; return true; }},
    recovery: {
      async spend(userId, code) { if (code !== 'ABCD-EFGH-JKMN-PQRS' || spentCodes.has(code)) return false; spentCodes.add(code); state.recoveryLeft--; return true; },
      async remaining() { return {left: state.recoveryLeft, low: false}; },
    },
    ...extra,
  };
  const trustedProxies = parseTrustedProxies('none');
  const accounts = createAccounts({people, sessions: /** @type {any} */ (session), factors: /** @type {any} */ (factors), hasher, limits: memoryLimits(), origin, trustedProxies, signup: 'invite', pause: async () => {}});
  const server = application({projects: new Map(), store: {}, accounts, trustedProxies});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const jar = new Map();
  const send = async (method, path, body) => {
    const response = await fetch(base + path, {method, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
      headers: {origin, ...(body === undefined ? {} : {'content-type': 'application/json'}), cookie: [...jar].map(([name, value]) => name + '=' + value).join('; ')}});
    for (const line of response.headers.getSetCookie()) {
      const [name, ...value] = line.split(';')[0].split('=');
      if (/Max-Age=0/i.test(line)) jar.delete(name); else jar.set(name, value.join('='));
    }
    return {status: response.status, body: await response.json().catch(() => null)};
  };
  return {jar, send, sessions, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })};
}
const password = {email: 'ola@example.test', password: strong};

test('a person with a factor gets only the half-signed-in cookie, which opens nothing else', async () => {
  const app = await running();
  try {
    assert.deepEqual(await app.send('POST', '/auth/password', password), {status: 200, body: {second_step: true, methods: ['authenticator', 'recovery']}});
    assert.deepEqual([...app.jar.keys()], ['__Host-envsync-second']);
    assert.equal(app.sessions.size, 0);
    for (const path of ['/v1/me', '/v1/me/sessions']) assert.equal((await app.send('GET', path)).status, 401, path);
    assert.equal((await app.send('DELETE', '/v1/me/sessions')).status, 401);
  } finally {
    await app.close();
  }
});

test('the right code finishes the second step once and the session says it passed it', async () => {
  const app = await running();
  try {
    await app.send('POST', '/auth/password', password);
    assert.deepEqual(await app.send('POST', '/auth/second', {code: '123456'}), {status: 200, body: {ok: true}});
    assert.deepEqual([...app.jar.keys()], ['__Host-envsync']);
    assert.equal([...app.sessions.values()][0].secondFactor, true);
    assert.equal((await app.send('POST', '/auth/second', {code: '123456'})).status, 401, 'nothing is waiting any more');
  } finally {
    await app.close();
  }
});

test('a wrong or malformed code is refused, five end the wait, and a recovery code works with its count', async () => {
  const app = await running();
  try {
    await app.send('POST', '/auth/password', password);
    assert.equal((await app.send('POST', '/auth/second', {})).status, 400);
    assert.equal((await app.send('POST', '/auth/second', {code: '123456', recovery: 'x'})).status, 400);
    for (let n = 0; n < 4; n++) assert.equal((await app.send('POST', '/auth/second', {code: '000000'})).body.code, 'code');
    assert.equal((await app.send('POST', '/auth/second', {code: '000000'})).body.code, 'expired');
    assert.equal((await app.send('POST', '/auth/second', {code: '123456'})).status, 401);
    await app.send('POST', '/auth/password', password);
    const done = await app.send('POST', '/auth/second', {recovery: 'ABCD-EFGH-JKMN-PQRS'});
    assert.deepEqual(done.body, {ok: true, recovery: {left: 7, low: false}});
  } finally {
    await app.close();
  }
});

/** A passkey store that knows one good answer, and the challenge kept under a key. */
function passkeyStore() {
  const kept = new Map();
  return {
    kept,
    passkeys: {
      async beginAssertion(userId, key) { kept.set(key, userId); return {challenge: 'ch-' + key.length, rpId: 'envsync.example.test'}; },
      async assert(userId, key, response) { const had = kept.get(key) === userId; kept.delete(key); return had && response.id === 'good'; },
    },
    methods: async () => ['authenticator', 'passkey', 'recovery'],
  };
}

test('the answer to the first step lists what can answer the second, and a waiting sign-in can be asked', async () => {
  const app = await running(passkeyStore());
  try {
    assert.equal((await app.send('GET', '/v1/auth/second')).status, 401, 'nothing is waiting yet');
    assert.deepEqual((await app.send('POST', '/auth/password', password)).body, {second_step: true, methods: ['authenticator', 'passkey', 'recovery']});
    assert.deepEqual((await app.send('GET', '/v1/auth/second')).body, {methods: ['authenticator', 'passkey', 'recovery']});
  } finally {
    await app.close();
  }
});

test('a passkey answers the second step once, only for the challenge made for this waiting sign-in', async () => {
  const app = await running(passkeyStore());
  try {
    await app.send('POST', '/auth/password', password);
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'good'}})).body.code, 'code', 'no challenge was asked for yet');
    assert.equal((await app.send('POST', '/auth/second/passkey', {})).body.rpId, 'envsync.example.test');
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'other'}})).body.code, 'code');
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'good'}})).body.code, 'code', 'the challenge was spent by the wrong answer');
    await app.send('POST', '/auth/second/passkey', {});
    assert.deepEqual(await app.send('POST', '/auth/second', {passkey: {id: 'good'}}), {status: 200, body: {ok: true}});
    assert.equal([...app.sessions.values()][0].secondFactor, true);
    assert.equal((await app.send('POST', '/auth/second/passkey', {})).status, 401, 'the waiting sign-in is gone');
  } finally {
    await app.close();
  }
});

test('a passkey and a code together, or a passkey that is not an object, are refused, and wrong passkeys end the wait like wrong codes', async () => {
  const app = await running(passkeyStore());
  try {
    await app.send('POST', '/auth/password', password);
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'good'}, code: '123456'})).status, 400);
    assert.equal((await app.send('POST', '/auth/second', {passkey: 'good'})).status, 400);
    for (let n = 0; n < 4; n++) assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'bad'}})).body.code, 'code');
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'bad'}})).body.code, 'expired');
  } finally {
    await app.close();
  }
});

test('without passkeys the options route says so and the second step takes none', async () => {
  const app = await running();
  try {
    await app.send('POST', '/auth/password', password);
    assert.equal((await app.send('POST', '/auth/second/passkey', {})).status, 404);
    assert.equal((await app.send('POST', '/auth/second', {passkey: {id: 'good'}})).status, 400);
    assert.deepEqual((await app.send('GET', '/v1/auth/second')).body, {methods: ['authenticator', 'recovery']});
  } finally {
    await app.close();
  }
});
