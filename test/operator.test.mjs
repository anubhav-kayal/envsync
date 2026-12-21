import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeEmail} from '../src/server/accounts.mjs';
import {codeDigest, newCode, normalizeCode, OperatorError, operatorCommands, organizationNames, runOperator} from '../src/server/operator.mjs';

test('a code is four groups of four from an alphabet without look-alikes, and differs each time', () => {
  const seen = new Set();
  for (let index = 0; index < 200; index++) {
    const code = newCode();
    assert.match(code, /^(?:[A-HJKMNP-Z2-9]{4}-){3}[A-HJKMNP-Z2-9]{4}$/);
    seen.add(code);
  }
  assert.equal(seen.size, 200);
});

test('a typed code ignores case, spaces and hyphens, and anything else is refused', () => {
  const code = newCode();
  const plain = normalizeCode(code);
  assert.equal(plain.length, 16);
  assert.equal(normalizeCode(code.toLowerCase().replaceAll('-', ' ')), plain);
  assert.equal(normalizeCode(' ' + code + ' '), plain);
  for (const bad of [undefined, null, 5, '', 'ABCD', plain + 'A', 'ABCD-EFGH-IJKL-MNP0', 'x'.repeat(100), '1'.repeat(16)]) {
    assert.equal(normalizeCode(bad), null, String(bad));
  }
});

test('a code is stored by a digest that depends on its purpose', () => {
  const plain = normalizeCode(newCode());
  assert.notEqual(codeDigest('setup', plain), codeDigest('recovery', plain));
  assert.match(codeDigest('setup', plain), /^[a-f0-9]{64}$/);
  assert.ok(!codeDigest('setup', plain).includes(plain));
});

test('organization names are plain, distinct and few', () => {
  assert.deepEqual(organizationNames([' Acme ', '', 'Beta']), ['Acme', 'Beta']);
  assert.throws(() => organizationNames(['Acme', 'acme']), OperatorError);
  assert.throws(() => organizationNames(['x'.repeat(101)]), OperatorError);
  assert.throws(() => organizationNames(['bad\nname']), OperatorError);
  assert.throws(() => organizationNames(Array.from({length: 21}, (_, index) => 'o' + index)), OperatorError);
});

test('setup prints a code once and never the digest, and recover needs a known address', async () => {
  const queries = [];
  const admin = {async query(sql, args) {
    queries.push([sql.trim().split(/\s+/)[0], args]);
    return {rows: sql.includes('SELECT id') && args[0] === 'ann@example.test' ? [{id: 'u1'}] : []};
  }};
  const lines = [];
  await runOperator(['setup', 'Acme'], admin, line => lines.push(line));
  const printed = lines[0].match(/[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/)[0];
  const [, [digest, purpose, userId, data, hours]] = queries[0];
  assert.deepEqual([purpose, userId, data, hours], ['setup', null, {organizations: ['Acme']}, 24]);
  assert.equal(digest, codeDigest('setup', normalizeCode(printed)));
  assert.match(lines[1], /Acme/);

  lines.length = 0;
  queries.length = 0;
  await runOperator(['recover', ' Ann@Example.test '], admin, line => lines.push(line));
  assert.deepEqual(queries.map(([verb]) => verb), ['SELECT', 'DELETE', 'INSERT']);
  assert.equal(queries[2][1][2], 'u1');
  assert.equal(queries[2][1][4], 1);
  await assert.rejects(runOperator(['recover', 'nobody@example.test'], admin, () => {}), /No password account/);
  await assert.rejects(runOperator(['recover'], admin, () => {}), OperatorError);
  await assert.rejects(runOperator(['bogus'], admin, () => {}), /Commands:/);
});

test('an email address is trimmed, lower-cased and must look like one', () => {
  assert.equal(normalizeEmail('  Ann@Example.TEST '), 'ann@example.test');
  for (const bad of [undefined, 5, '', 'ann', 'ann@', '@example.test', 'ann@example', 'a b@example.test', 'ann@@example.test', 'a@b..c', 'x'.repeat(250) + '@example.test']) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
});

test('reset-factors removes everything in one transaction on one connection, records it, and refuses unknown, doubled or factorless accounts', async () => {
  const queries = [];
  let released = 0;
  const client = {async query(sql) { queries.push(sql.trim().split(/\s+/).slice(0, 3).join(' ')); return {rows: []}; }, release() { released += 1; }};
  const accounts = {'ann@example.test': [{id: 'u1', name: 'Ann Example', has_factor: true}], 'none@example.test': [{id: 'u2', name: 'No Factor', has_factor: false}],
    'both@example.test': [{id: 'u3'}, {id: 'u4'}]};
  const admin = {async query(sql, args) { return {rows: accounts[args[0]] ?? []}; }, connect: async () => client};
  const lines = [];
  await runOperator(['reset-factors', ' Ann@Example.test '], admin, line => lines.push(line));
  assert.deepEqual(queries, ['BEGIN', 'DELETE FROM envsync_totp', 'DELETE FROM envsync_passkeys', 'DELETE FROM envsync_recovery_codes', 'DELETE FROM envsync_challenges',
    'DELETE FROM envsync_sessions', 'UPDATE envsync_users SET', 'INSERT INTO envsync_activity(organization_id,', 'COMMIT']);
  assert.equal(released, 1);
  assert.match(lines.join(' '), /security record/);
  await assert.rejects(runOperator(['reset-factors', 'ghost@example.test'], admin, () => {}), /No account uses/);
  await assert.rejects(runOperator(['reset-factors', 'both@example.test'], admin, () => {}), /More than one/);
  await assert.rejects(runOperator(['reset-factors', 'none@example.test'], admin, () => {}), /no second factor/);
  await assert.rejects(runOperator(['reset-factors'], admin, () => {}), /Usage/);
  assert.equal(queries.length, 9, 'the refusals changed nothing');
});

test('the server entry point reads the operator command list instead of keeping its own', async () => {
  const {readFile} = await import('node:fs/promises');
  const main = await readFile(new URL('../src/server/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /operatorCommands\.includes\(process\.argv\[2\]\)/);
  assert.equal(/\[\s*'setup'/.test(main), false, 'no second list of commands');
  assert.deepEqual(operatorCommands, ['setup', 'recover', 'reset-factors', 'rekey']);
  const source = await readFile(new URL('../src/server/operator.mjs', import.meta.url), 'utf8');
  for (const command of operatorCommands) assert.match(source, new RegExp("command === '" + command + "'"), command + ' is handled');
});

test('rekey needs the key file and takes no arguments', async () => {
  await assert.rejects(runOperator(['rekey'], {query: async () => ({rows: []})}, () => {}), /ENVSYNC_KEYS_FILE/);
  await assert.rejects(runOperator(['rekey', 'now'], {query: async () => ({rows: []})}, () => {}), /Usage: rekey/);
});
