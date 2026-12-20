import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {after, before, test} from 'node:test';
import {promisify} from 'node:util';
import {migrate} from '../src/server/migrations.mjs';
import {startupProblems} from '../src/server/startup.mjs';
import {freshDatabase} from './lib/database.mjs';

const run = promisify(execFile);
const main = new URL('../src/server/main.mjs', import.meta.url).pathname;

let db;
let runtime;
before(async () => {
  db = await freshDatabase({role: true, roleStyle: 'hyphen'});
  await migrate(db.admin);
  runtime = db.runtime();
});
after(() => db.drop());

test('a role name with a hyphen gets a quoted GRANT from startup and a working migrate', async () => {
  assert.ok(db.roleName.includes('-'));
  const text = (await startupProblems(runtime)).join('\n');
  assert.ok(text.includes('TO "' + db.roleName + '";'), text);
  assert.deepEqual(await migrate(db.admin, undefined, {runtimeRole: db.roleName}), []);
  assert.deepEqual(await startupProblems(runtime), []);
});

test('revoking USAGE on schema public is reported as the cause, not as missing tables', async () => {
  const quoted = '"' + db.roleName + '"';
  await db.admin.query('REVOKE USAGE ON SCHEMA public FROM PUBLIC');
  await db.admin.query('REVOKE USAGE ON SCHEMA public FROM ' + quoted);
  try {
    const text = (await startupProblems(runtime)).join('\n');
    assert.match(text, /cannot use schema public/);
    assert.ok(text.includes('GRANT USAGE ON SCHEMA public TO ' + quoted));
    assert.equal(text.includes('does not exist'), false, text);
    assert.deepEqual(await migrate(db.admin, undefined, {runtimeRole: db.roleName}), []);
    assert.deepEqual(await startupProblems(runtime), []);
  } finally {
    await db.admin.query('GRANT USAGE ON SCHEMA public TO PUBLIC');
  }
});

test('the migrate command needs only a database URL and explains a missing role', async () => {
  const env = {PATH: process.env.PATH, ADMIN_DATABASE_URL: db.adminUrl};
  const ok = await run(process.execPath, [main, 'migrate'], {env: {...env, ENVSYNC_RUNTIME_ROLE: db.roleName}});
  assert.match(ok.stdout, /up to date/);
  await assert.rejects(run(process.execPath, [main, 'migrate'], {env: {...env, ENVSYNC_RUNTIME_ROLE: 'nobody_here'}}),
    (/** @type {any} */ error) => /Role nobody_here does not exist/.test(error.stderr) && error.code === 1);
  await assert.rejects(run(process.execPath, [main, 'migrate'], {env: {PATH: process.env.PATH}}),
    (/** @type {any} */ error) => /ADMIN_DATABASE_URL/.test(error.stderr));
});
