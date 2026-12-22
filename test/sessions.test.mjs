import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeProblem, clearedSessionCookie, newToken, postgresSessions, readCookie, recentProblem, recentSeconds, sessionCookie, tokenDigest, verifiedProblem, verifySeconds,
} from '../src/server/sessions.mjs';

const origin = 'https://envsync.example.test';
const request = headers => ({headers});

test('a change needs the exact origin, and a JSON route needs a JSON content type', () => {
  const json = {origin, 'content-type': 'application/json'};
  assert.equal(changeProblem(request(json), origin), null);
  assert.equal(changeProblem(request({...json, 'content-type': 'Application/JSON; charset=utf-8'}), origin), null);
  for (const wrong of [undefined, 'null', origin + '/', 'http://envsync.example.test', 'https://envsync.example.test:8443',
    'https://envsync.example.test.evil.test', 'https://ENVSYNC.example.test']) {
    assert.deepEqual(changeProblem(request({...json, origin: wrong}), origin)?.status, 403, String(wrong));
  }
  for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/jsonp']) {
    const problem = changeProblem(request({origin, 'content-type': type}), origin);
    assert.deepEqual([problem?.status, problem?.code], [415, 'content_type'], String(type));
  }
  assert.equal(changeProblem(request({origin}), origin, {json: false}), null, 'a change without a body needs only the origin');
  assert.equal(changeProblem(request({}), origin, {json: false})?.code, 'origin');
});

test('the cookie is host-bound, secure, script-proof and not sent on cross-site posts', () => {
  const header = sessionCookie('abc');
  assert.match(header, /^__Host-envsync=abc; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800$/);
  assert.match(clearedSessionCookie(), /^__Host-envsync=; .*Max-Age=0$/);
  assert.equal(readCookie(request({cookie: 'a=1; __Host-envsync=tok; b=2'}), '__Host-envsync'), 'tok');
  assert.equal(readCookie(request({}), '__Host-envsync'), undefined);
});

test('a token has 256 bits and only its digest identifies it', () => {
  const token = newToken();
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.notEqual(newToken(), token);
  assert.match(tokenDigest(token), /^[a-f0-9]{64}$/);
  assert.notEqual(tokenDigest(token), token);
});

/** A store whose connection records statements and answers from a script. */
function scripted(answer) {
  const calls = [];
  return {
    calls,
    async within(settings, work) {
      calls.push(['scope', settings]);
      return work({async query(sql, args) {
        calls.push([sql.trim().split(/\s+/)[0], args]);
        return answer(sql, args) ?? {rows: [], rowCount: 0};
      }});
    },
  };
}

test('a malformed cookie never reaches the database', async () => {
  const store = scripted(() => assert.fail('no query'));
  const sessions = postgresSessions(store);
  for (const value of [undefined, '', 'short', 'x'.repeat(201), 42]) assert.equal(await sessions.find(value), null);
  await sessions.end(undefined);
  assert.deepEqual(store.calls, []);
});

test('a session is looked up under its own digest, and idle time is extended only when stale', async () => {
  const token = newToken();
  for (const stale of [false, true]) {
    const store = scripted(sql => /^\s*SELECT/.test(sql)
      ? {rows: [{digest: tokenDigest(token), userId: 'u1', stale}]} : undefined);
    const session = await postgresSessions(store).find(token);
    assert.deepEqual(session, {digest: tokenDigest(token), userId: 'u1'});
    assert.deepEqual(store.calls[0], ['scope', {'envsync.credential': tokenDigest(token)}]);
    assert.equal(store.calls.some(([verb]) => verb === 'UPDATE'), stale);
  }
  assert.equal(await postgresSessions(scripted(() => undefined)).find(token), null);
});

test('a sign-in is recent for ten minutes, and never when its time is missing or in the future', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const at = seconds => ({authenticatedAt: new Date(now - seconds * 1000)});
  assert.equal(recentSeconds, 600);
  assert.equal(recentProblem(at(0), now), null);
  assert.equal(recentProblem(at(599), now), null);
  assert.equal(recentProblem({authenticatedAt: new Date(now - 599000).toISOString()}, now), null);
  const stale = recentProblem(at(600), now);
  assert.deepEqual(stale, {status: 403, code: 'recent_signin', title: 'Sign in again to do this'});
  assert.notEqual(recentProblem(at(-3600), now), null, 'a time in the future is not proof');
  assert.notEqual(recentProblem(null, now), null);
  assert.notEqual(recentProblem({authenticatedAt: 'garbage'}, now), null);
});

test('a second-factor check holds for ten minutes on its own session, and never when its time is missing, past or garbled', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  assert.equal(verifySeconds, 600);
  assert.equal(verifiedProblem({verifiedUntil: new Date(now + 1000)}, now), null);
  assert.equal(verifiedProblem({verifiedUntil: new Date(now + 1000).toISOString()}, now), null);
  const refused = {status: 403, code: 'verify_required', title: 'Check it is you with your second factor to do this'};
  for (const session of [{verifiedUntil: new Date(now)}, {verifiedUntil: new Date(now - 1000)}, {verifiedUntil: null}, {}, null, {verifiedUntil: 'garbage'}]) {
    assert.deepEqual(verifiedProblem(session, now), refused, JSON.stringify(session));
  }
});

test('verifying names one session by its digest and sets only that row, for ten minutes', async () => {
  const store = scripted(() => ({rows: [], rowCount: 1}));
  assert.equal(await postgresSessions(store).verify('d'.repeat(64)), true);
  assert.deepEqual(store.calls[0], ['scope', {'envsync.credential': 'd'.repeat(64)}]);
  assert.deepEqual(store.calls[1], ['UPDATE', ['d'.repeat(64), 600]]);
  assert.equal(await postgresSessions(scripted(() => ({rows: [], rowCount: 0}))).verify('e'.repeat(64)), false);
});

test('locking names one session by its digest and clears only that row\'s Verify time', async () => {
  const store = scripted(() => ({rows: [], rowCount: 1}));
  assert.equal(await postgresSessions(store).lock('d'.repeat(64)), true);
  assert.deepEqual(store.calls[0], ['scope', {'envsync.credential': 'd'.repeat(64)}]);
  assert.deepEqual(store.calls[1], ['UPDATE', ['d'.repeat(64)]]);
  assert.match(store.calls[1][0], /^UPDATE/);
  assert.equal(await postgresSessions(scripted(() => ({rows: [], rowCount: 0}))).lock('e'.repeat(64)), false);
});

test('a return route is a dashboard fragment and nothing else', async () => {
  const {returnRoute} = await import('../src/server/sessions.mjs');
  for (const good of ['#/', '#/projects/billing', '#/account', '#/a.b-c_d/e']) assert.equal(returnRoute(good), good);
  for (const bad of ['', '/', '#', '#projects', '//x', 'https://x', '#/handoff/hand-x/key', '#/a b', '#/a?b', '#/a#b', '#/\\x', '#/' + 'a'.repeat(199), null, undefined, 5, ['#/a']]) assert.equal(returnRoute(bad), null, String(bad));
});
