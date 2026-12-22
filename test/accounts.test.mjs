import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {AddressTaken, createAccounts, normalizeEmail} from '../src/server/accounts.mjs';
import {parseTrustedProxies} from '../src/server/client-address.mjs';
import {memoryLimits} from '../src/server/limits.mjs';
import {createPasswordHasher} from '../src/server/passwords.mjs';
import {application} from '../src/server/server.mjs';

const origin = 'https://envsync.example.test';
const strong = 'correct horse battery';

/** A fast stand-in for scrypt that still counts its calls. */
function fastHasher(options = {}) {
  const calls = [];
  const derive = options.derive ?? (async (password, salt, length) => {
    calls.push(String(password));
    return createHash('sha256').update(String(password)).update(salt).digest().subarray(0, length);
  });
  return {hasher: createPasswordHasher({...options, derive}), calls};
}

/** In-memory people and sessions with the same methods as the PostgreSQL ones. */
function fakePeople(hasher) {
  const users = new Map();
  const codes = new Map();
  const sessions = new Map();
  let counter = 0;
  const people = {
    users, codes,
    async findByAddress(email) {
      const user = [...users.values()].find(item => item.email === email);
      return user ? {id: user.id, name: user.name, hash: user.hash} : null;
    },
    async upgradeHash(id, old, hash) { const user = users.get(id); if (user.hash !== old) return false; user.hash = hash; return true; },
    async codeLive(purpose, code) { return codes.get(purpose + ':' + String(code).toUpperCase().replace(/[\s-]/g, '')) !== undefined; },
    async register({email, name, hash, code}) {
      let organizations = [];
      if (code) {
        const key = 'setup:' + String(code).toUpperCase().replace(/[\s-]/g, '');
        if (!codes.has(key)) return null;
        organizations = codes.get(key).organizations ?? [];
      }
      if ([...users.values()].some(user => user.email === email)) throw new AddressTaken();
      if (code) codes.delete('setup:' + String(code).toUpperCase().replace(/[\s-]/g, ''));
      const id = 'user-' + ++counter;
      users.set(id, {id, email, name, hash});
      return {id, organizations};
    },
    async account(id) { const user = users.get(id); return user && {id, email: user.email, name: user.name, hasPassword: Boolean(user.hash), identities: []}; },
    async addPassword(id, hash) {
      const user = users.get(id);
      if (user.hash) return 'has_password';
      if (user.email.startsWith('taken')) return 'unavailable';
      user.hash = hash;
      return 'added';
    },
    async rename(id, name) { users.get(id).name = name; },
    async passwordHash(id) { return users.get(id).hash ?? null; },
    async setPassword(id, hash, keep) {
      users.get(id).hash = hash;
      let ended = 0;
      for (const [token, session] of sessions) if (session.userId === id && token !== keep) { sessions.delete(token); ended++; }
      return ended;
    },
    async recover({code, hash}) {
      const key = 'recovery:' + String(code).toUpperCase().replace(/[\s-]/g, '');
      const found = codes.get(key);
      if (!found) return null;
      codes.delete(key);
      users.get(found.userId).hash = hash;
      for (const [token, session] of sessions) if (session.userId === found.userId) sessions.delete(token);
      return found.userId;
    },
  };
  const store = {
    sessions,
    async create(userId, details) { const token = 'token-' + ++counter + '-'.padEnd(30, 'x'); sessions.set(token, {userId, ...details}); return token; },
    async end(token) { sessions.delete(token); },
    async find(token) { const found = sessions.get(token); return found ? {userId: found.userId, digest: token, authenticatedAt: found.authenticatedAt ?? new Date()} : null; },
    async reauthenticate(token) { const found = sessions.get(token); if (found) found.authenticatedAt = new Date(); return Boolean(found); },
    async list(userId) { return [...sessions].filter(([, item]) => item.userId === userId).map(([token]) => ({digest: token, label: '', address: null})); },
    async endOthers(userId, keep) { let n = 0; for (const [token, item] of sessions) if (item.userId === userId && token !== keep) { sessions.delete(token); n++; } return n; },
    async endOne(userId, digest) { return sessions.get(digest)?.userId === userId && sessions.delete(digest); },
  };
  return {people, sessions: store, async addUser(email, password) {
    const id = 'seed-' + ++counter;
    users.set(id, {id, email, name: '', hash: password === null ? undefined : await hasher.hash(password)});
    return id;
  }};
}

async function running({signup = 'invite', hasherOptions, limits = memoryLimits(), trusted = 'none', pause = async () => {}} = {}) {
  const {hasher, calls} = fastHasher(hasherOptions);
  const fake = fakePeople(hasher);
  const signedOut = [];
  const accounts = createAccounts({
    people: fake.people, sessions: fake.sessions, hasher, limits, origin,
    trustedProxies: parseTrustedProxies(trusted), signup, pause, onSignOut: request => signedOut.push(request.url),
  });
  const server = application({projects: new Map(), store: {}, accounts, trustedProxies: parseTrustedProxies(trusted)});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: 'POST', redirect: 'manual',
    headers: {origin, 'content-type': 'application/json', ...headers},
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const answer = async response => ({status: response.status, retry: response.headers.get('retry-after'), cookie: response.headers.get('set-cookie'), body: await response.json().catch(() => null)});
  return {...fake, hasher, calls, limits, signedOut, base, post, answer, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })};
}

test('unknown and wrong-password sign-ins look the same, and cost the same hashing', async () => {
  const app = await running();
  try {
    await app.addUser('ann@example.test', strong);
    app.calls.length = 0;
    const attempts = {};
    for (const [name, body] of Object.entries({
      wrong: {email: 'ann@example.test', password: 'not the password'},
      unknown: {email: 'nobody@example.test', password: 'not the password'},
      malformed: {email: 'nobody', password: 'not the password'},
      empty: {email: 'ann@example.test', password: ''},
    })) {
      const before = app.calls.length;
      attempts[name] = {...await app.answer(await app.post('/auth/password', body)), work: app.calls.length - before};
    }
    const {wrong, unknown, malformed, empty} = attempts;
    for (const other of [unknown, malformed, empty]) {
      assert.deepEqual([other.status, other.body, other.cookie, other.work], [wrong.status, wrong.body, null, 1]);
    }
    assert.deepEqual(wrong.body, {title: 'Email or password is incorrect', status: 401, code: 'credentials'});
  } finally {
    await app.close();
  }
});

test('the right password starts a session and sets a host-bound cookie; the case of the address does not matter', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    const good = await app.answer(await app.post('/auth/password', {email: ' ANN@example.test ', password: strong}, {'user-agent': 'TestBrowser/1'}));
    assert.deepEqual([good.status, good.body], [200, {ok: true}]);
    assert.match(good.cookie, /^__Host-envsync=token-\d+-x+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800$/);
    const [session] = [...app.sessions.sessions.values()];
    assert.deepEqual([session.userId, session.label, session.address], [id, 'TestBrowser/1', '127.0.0.1']);
    assert.ok(!good.cookie.includes(strong));
  } finally {
    await app.close();
  }
});

test('a sign-in must come from the origin, as JSON, by POST', async () => {
  const app = await running();
  try {
    await app.addUser('ann@example.test', strong);
    const body = {email: 'ann@example.test', password: strong};
    assert.equal((await app.post('/auth/password', body, {origin: 'https://evil.example.test'})).status, 403);
    assert.equal((await fetch(app.base + '/auth/password', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})).status, 403);
    assert.equal((await app.post('/auth/password', body, {'content-type': 'text/plain'})).status, 415);
    assert.equal((await app.post('/auth/password', '{bad')).status, 400);
    assert.equal((await app.post('/auth/password', '[]')).status, 400);
    assert.equal((await fetch(app.base + '/auth/password', {headers: {origin}})).status, 404);
    assert.equal(app.sessions.sessions.size, 0);
  } finally {
    await app.close();
  }
});

test('a full hashing queue answers 429 with a retry time', async () => {
  const release = [];
  const app = await running({hasherOptions: {concurrency: 1, queue: 1, derive: (password) => new Promise(resolve => release.push(() => resolve(Buffer.alloc(32, password.length))))}});
  try {
    const sign = () => app.post('/auth/password', {email: 'x@example.test', password: 'abc'});
    const first = sign();
    const second = sign();
    await new Promise(resolve => setTimeout(resolve, 50));
    const third = await app.answer(await sign());
    assert.deepEqual([third.status, third.retry, third.body.code], [429, '2', 'busy']);
    while (release.length) release.shift()();
    await new Promise(resolve => setTimeout(resolve, 20));
    while (release.length) release.shift()();
    assert.deepEqual([(await first).status, (await second).status], [401, 401]);
  } finally {
    await app.close();
  }
});

test('ten wrong passwords block that address and account pair, even for the right password, and a sign-in elsewhere still works', async () => {
  const app = await running({trusted: '127.0.0.1'});
  try {
    await app.addUser('ann@example.test', strong);
    const from = address => ({'x-forwarded-for': address});
    const attempt = (password, address) => app.post('/auth/password', {email: 'ann@example.test', password}, from(address)).then(app.answer);
    for (let index = 0; index < 9; index++) assert.equal((await attempt('nope', '203.0.113.7')).status, 401);
    const tenth = await attempt('nope', '203.0.113.7');
    assert.equal(tenth.status, 429);
    assert.ok(Number(tenth.retry) > 800 && Number(tenth.retry) <= 900, 'retry-after ' + tenth.retry);
    assert.equal((await attempt(strong, '203.0.113.7')).status, 429, 'the right password does not get past a block');
    assert.equal((await attempt(strong, '203.0.113.8')).status, 200, 'the owner elsewhere is not locked out');
  } finally {
    await app.close();
  }
});

test('the owner signs in during a guessing attack from many addresses, and only the wrong guesses wait', async () => {
  const pauses = [];
  const app = await running({trusted: '127.0.0.1', pause: async seconds => { pauses.push(seconds); }});
  try {
    await app.addUser('ann@example.test', strong);
    const attempt = (password, address) => app.post('/auth/password', {email: 'ann@example.test', password}, {'x-forwarded-for': address}).then(app.answer);
    for (let index = 0; index < 120; index++) {
      const wrong = await attempt('nope' + index, '198.51.100.' + (index % 250 + 1));
      assert.equal(wrong.status, 401, 'a guess is answered, never blocked on the account');
      // The owner signs in from their own address in the middle of the attack, every time.
      if (index % 20 === 19) assert.equal((await attempt(strong, '203.0.113.50')).status, 200, 'the owner is never refused');
    }
    assert.ok(pauses.length > 100, 'guesses past the fifth wait');
    assert.ok(pauses.every(seconds => seconds > 0 && seconds <= 2), 'every wait is short and bounded');
    pauses.length = 0;
    assert.equal((await attempt(strong, '203.0.113.50')).status, 200);
    assert.deepEqual(pauses, [], 'the right password does not wait');
  } finally {
    await app.close();
  }
});

test('no limit bucket refuses a correct password because of failures from other places', async () => {
  const app = await running({trusted: '127.0.0.1'});
  try {
    await app.addUser('ann@example.test', strong);
    for (let index = 0; index < 400; index++) {
      await app.post('/auth/password', {email: 'ann@example.test', password: 'nope' + index}, {'x-forwarded-for': '10.' + (index % 200) + '.0.9'}).then(app.answer);
    }
    const owner = await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: strong}, {'x-forwarded-for': '203.0.113.99'}));
    assert.equal(owner.status, 200);
  } finally {
    await app.close();
  }
});

test('a success clears its own pair only', async () => {
  const app = await running({trusted: '127.0.0.1'});
  try {
    await app.addUser('ann@example.test', strong);
    await app.addUser('bob@example.test', strong);
    const attempt = (email, password, address) => app.post('/auth/password', {email, password}, {'x-forwarded-for': address}).then(app.answer);
    for (let index = 0; index < 5; index++) await attempt('ann@example.test', 'nope', '203.0.113.7');
    for (let index = 0; index < 5; index++) await attempt('bob@example.test', 'nope', '203.0.113.7');
    assert.equal((await attempt('ann@example.test', strong, '203.0.113.7')).status, 200);
    // Ann's pair is clear (5 more wrong passwords are allowed again), Bob's still holds five.
    for (let index = 0; index < 4; index++) assert.equal((await attempt('ann@example.test', 'nope', '203.0.113.7')).status, 401);
    for (let index = 0; index < 4; index++) assert.equal((await attempt('bob@example.test', 'nope', '203.0.113.7')).status, 401);
    assert.equal((await attempt('bob@example.test', 'nope', '203.0.113.7')).status, 429, 'Bob\'s count carried on from five');
  } finally {
    await app.close();
  }
});

test('signing out ends the session, clears the cookie and needs the origin', async () => {
  const app = await running();
  try {
    await app.addUser('ann@example.test', strong);
    const signedIn = await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: strong}));
    const cookie = signedIn.cookie.split(';')[0];
    const token = cookie.split('=')[1];
    assert.ok(app.sessions.sessions.has(token));
    const foreign = await fetch(app.base + '/auth/logout', {method: 'POST', redirect: 'manual', headers: {cookie, origin: 'https://evil.example.test'}});
    assert.equal(foreign.status, 403);
    assert.ok(app.sessions.sessions.has(token), 'a cross-site post cannot sign anyone out');
    const out = await fetch(app.base + '/auth/logout', {method: 'POST', redirect: 'manual', headers: {cookie, origin}});
    assert.equal(out.status, 303);
    assert.equal(out.headers.get('location'), '/');
    assert.match(out.headers.get('set-cookie'), /^__Host-envsync=; .*Max-Age=0$/);
    assert.equal(app.sessions.sessions.size, 0);
    assert.deepEqual(app.signedOut, ['/auth/logout'], 'the in-memory OIDC session is dropped too');
  } finally {
    await app.close();
  }
});

test('registration needs a setup code unless sign-up is open, and a weak password is refused before any code is spent', async () => {
  const app = await running();
  try {
    const body = {email: 'new@example.test', name: 'New', password: strong};
    assert.deepEqual((await app.answer(await app.post('/auth/register', body))).body.code, 'invite_only');
    app.people.codes.set('setup:ABCDEFGHJKMNPQRS', {organizations: ['Acme']});
    const weak = await app.answer(await app.post('/auth/register', {...body, password: 'short', code: 'ABCD-EFGH-JKMN-PQRS'}));
    assert.deepEqual([weak.status, weak.body.code], [400, 'password']);
    assert.equal(await app.people.codeLive('setup', 'ABCD-EFGH-JKMN-PQRS'), true);
    const wrong = await app.answer(await app.post('/auth/register', {...body, code: 'AAAA-AAAA-AAAA-AAAA'}));
    assert.deepEqual([wrong.status, wrong.body.code], [401, 'code']);
    const made = await app.answer(await app.post('/auth/register', {...body, code: 'abcd efgh jkmn pqrs'}));
    assert.deepEqual([made.status, made.body], [201, {ok: true}]);
    assert.match(made.cookie, /^__Host-envsync=/);
    assert.equal((await app.answer(await app.post('/auth/register', {...body, code: 'ABCD-EFGH-JKMN-PQRS'}))).status, 401, 'the code worked once');
    assert.equal((await app.answer(await app.post('/auth/register', {...body, email: 'bad'}))).status, 403);
  } finally {
    await app.close();
  }
});

test('open sign-up registers without a code, refuses a taken address and bad input, and rate-limits itself', async () => {
  const app = await running({signup: 'open'});
  try {
    const register = body => app.post('/auth/register', body).then(app.answer);
    assert.equal((await register({email: 'a@example.test', name: 'A', password: strong})).status, 201);
    assert.equal((await register({email: 'a@example.test', name: 'A', password: strong})).body.code, 'address_taken');
    assert.equal((await register({email: 'nope', password: strong})).body.code, 'email');
    assert.equal((await register({email: 'b@example.test', name: 'x'.repeat(101), password: strong})).body.code, 'name');
    assert.equal((await register({email: 'b@example.test', password: 'x'.repeat(300)})).body.code, 'password');
    for (let index = 0; index < 7; index++) assert.equal((await register({email: 'c' + index + '@example.test', password: strong})).status, 201);
    const limited = await register({email: 'd@example.test', password: strong});
    assert.deepEqual([limited.status, limited.body.code], [429, 'limited']);
    assert.ok(Number(limited.retry) > 3000);
  } finally {
    await app.close();
  }
});

test('a recovery code sets a new password once and starts no session', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    app.people.codes.set('recovery:ABCDEFGHJKMNPQRS', {userId: id});
    const weak = await app.answer(await app.post('/auth/recover', {code: 'ABCD-EFGH-JKMN-PQRS', password: 'short'}));
    assert.equal(weak.body.code, 'password');
    const done = await app.answer(await app.post('/auth/recover', {code: 'abcd-efgh-jkmn-pqrs', password: 'a brand new passphrase'}));
    assert.deepEqual([done.status, done.cookie], [200, null]);
    assert.equal((await app.answer(await app.post('/auth/recover', {code: 'ABCD-EFGH-JKMN-PQRS', password: 'a brand new passphrase'}))).status, 401);
    assert.equal((await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: strong}))).status, 401);
    assert.equal((await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: 'a brand new passphrase'}))).status, 200);
  } finally {
    await app.close();
  }
});

test('guessing codes is counted by address and ends in 429', async () => {
  const app = await running();
  try {
    let last;
    for (let index = 0; index < 60; index++) last = await app.post('/auth/recover', {code: 'AAAA-AAAA-AAAA-AAAA', password: strong}).then(app.answer);
    assert.equal(last.status, 429);
  } finally {
    await app.close();
  }
});

test('a hash made with older parameters is upgraded after a good sign-in', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    const current = app.people.users.get(id).hash;
    app.people.users.get(id).hash = current.replace('scrypt$32768$8$3$', 'scrypt$16384$8$1$');
    assert.ok(app.hasher.needsRehash(app.people.users.get(id).hash));
    // The stand-in derives the same bytes whatever the parameters, so the old-form hash still verifies.
    assert.equal((await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: strong}))).status, 200);
    assert.equal(app.hasher.needsRehash(app.people.users.get(id).hash), false);
  } finally {
    await app.close();
  }
});

test('without accounts the password routes do not exist and the methods answer is unchanged', async () => {
  const server = application({projects: new Map(), store: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const post = await fetch(base + '/auth/password', {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: '{}'});
    assert.equal(post.status, 404);
    assert.deepEqual(await (await fetch(base + '/v1/auth/methods')).json(), {oidc: false});
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('accounts mode adds password and sign-up to the methods answer', async () => {
  const app = await running({signup: 'open'});
  try {
    assert.deepEqual(await (await fetch(app.base + '/v1/auth/methods')).json(), {oidc: false, password: true, signup: 'open', landing: true});
  } finally {
    await app.close();
  }
});

test('the account routes need a session cookie, check the origin on changes, and leave /v1/me/projects alone', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    assert.equal((await fetch(app.base + '/v1/me')).status, 401);
    const token = await app.sessions.create(id, {});
    const cookie = {cookie: '__Host-envsync=' + token};
    const me = await (await fetch(app.base + '/v1/me', {headers: cookie})).json();
    assert.deepEqual([me.email, me.hasPassword], ['ann@example.test', true]);
    const patch = (headers, body = {name: 'Ann'}) => fetch(app.base + '/v1/me', {method: 'PATCH', headers: {'content-type': 'application/json', ...cookie, ...headers}, body: JSON.stringify(body)});
    assert.equal((await patch({})).status, 403, 'no origin');
    assert.equal((await patch({origin: 'https://elsewhere.example'})).status, 403);
    assert.equal((await patch({origin, 'content-type': 'text/plain'})).status, 415);
    assert.equal((await patch({origin})).status, 200);
    assert.equal(app.people.users.get(id).name, 'Ann');
    // Not an account route, so today's answer stands: signed-in-through-OIDC only.
    assert.equal((await fetch(app.base + '/v1/me/projects', {headers: cookie})).status, 401);
  } finally {
    await app.close();
  }
});

test('a password change checks the current password and ends the other sessions only', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    const mine = await app.sessions.create(id, {});
    const theirs = await app.sessions.create(id, {});
    const send = body => fetch(app.base + '/v1/me/password', {method: 'PUT', headers: {origin, 'content-type': 'application/json', cookie: '__Host-envsync=' + mine}, body: JSON.stringify(body)});
    assert.equal((await send({current: 'nope nope nope', password: 'a brand new passphrase'})).status, 403);
    assert.equal((await send({current: strong, password: 'short'})).status, 400);
    const done = await send({current: strong, password: 'a brand new passphrase'});
    assert.deepEqual(await done.json(), {ok: true, ended: 1});
    assert.equal(app.sessions.sessions.has(mine), true);
    assert.equal(app.sessions.sessions.has(theirs), false);
    assert.equal((await app.answer(await app.post('/auth/password', {email: 'ann@example.test', password: 'a brand new passphrase'}))).status, 200);
  } finally {
    await app.close();
  }
});

test('a first password is refused before any hashing when one exists, and is limited by session', async () => {
  const app = await running();
  try {
    const has = await app.addUser('ann@example.test', strong);
    const withPassword = await app.sessions.create(has, {});
    const send = (token, password) => fetch(app.base + '/v1/me/password', {method: 'POST', headers: {origin, 'content-type': 'application/json', cookie: '__Host-envsync=' + token}, body: JSON.stringify({password})});
    app.calls.length = 0;
    for (let index = 0; index < 8; index++) {
      const refused = await send(withPassword, 'a brand new passphrase');
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).code, 'has_password');
    }
    assert.deepEqual(app.calls, [], 'an account with a password never pays for a hash');
    const bare = await app.sessions.create(await app.addUser('taken@example.test', null), {});
    for (let index = 0; index < 4; index++) assert.equal((await send(bare, 'a brand new passphrase')).status, 409, 'counted even though it failed');
    const limited = await send(bare, 'a brand new passphrase');
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal(app.calls.length, 4, 'the fifth try is refused before it hashes');
    const fresh = await app.sessions.create(await app.addUser('new@example.test', null), {});
    assert.equal((await send(fresh, 'a brand new passphrase')).status, 200, 'another session has its own count');
  } finally {
    await app.close();
  }
});

test('a stale session cannot change a password until the person proves who they are again', async () => {
  const app = await running();
  try {
    const id = await app.addUser('ann@example.test', strong);
    const token = await app.sessions.create(id, {});
    app.sessions.sessions.get(token).authenticatedAt = new Date(Date.now() - 11 * 60 * 1000);
    const call = (method, path, body) => fetch(app.base + path, {method, headers: {origin, 'content-type': 'application/json', cookie: '__Host-envsync=' + token}, body: JSON.stringify(body)});
    const refused = await call('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'});
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, 'recent_signin');
    assert.equal(app.people.users.get(id).hash !== undefined && await app.hasher.verify(strong, app.people.users.get(id).hash), true, 'nothing changed');
    assert.equal((await call('PATCH', '/v1/me', {name: 'Ann'})).status, 200, 'a name is not sensitive');
    assert.equal((await call('POST', '/v1/me/reauth', {password: 'not it at all'})).status, 403);
    assert.equal((await call('POST', '/v1/me/reauth', {password: strong})).status, 200);
    assert.equal((await call('PUT', '/v1/me/password', {current: strong, password: 'a brand new passphrase'})).status, 200);
  } finally {
    await app.close();
  }
});

test('an address with a control character, such as NUL, is not an address', () => {
  assert.equal(normalizeEmail('a\u0000@b.co'), null);
  assert.equal(normalizeEmail('a\t@b.co'), null);
  assert.equal(normalizeEmail('  A@B.co '), 'a@b.co');
});
