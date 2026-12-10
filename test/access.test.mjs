import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {manageAccess, memberUpdate, projectDirectory} from '../src/access.mjs';

const configuration = [{id: 'billing', organization: 'engineering', workspace: 'platform',
  reader: 'r'.repeat(32), writer: 'w'.repeat(32)}];

test('access directory omits credentials and includes optional organization and workspace labels', () => {
  const directory = projectDirectory(JSON.stringify(configuration));
  assert.deepEqual(directory, [
    {id: 'billing', organization: 'engineering', workspace: 'platform', maintainerEnabled: false},
  ]);
});

test('access edits add and remove memberships without changing unrelated roles', t => {
  const root = mkdtempSync(join(tmpdir(), 'envsync-access-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const projects = join(root, 'projects.json');
  const oidc = join(root, 'oidc.json');
  writeFileSync(projects, JSON.stringify(configuration));
  writeFileSync(oidc, JSON.stringify({issuer: 'https://issuer.example.invalid', members: {other: ['billing']}}));
  const options = {projects, oidc, subject: '__proto__', project: 'billing'};
  assert.equal(manageAccess('grant', {...options, role: 'maintainer'}).reloadRequired, true);
  const updated = JSON.parse(readFileSync(oidc));
  assert.equal(Object.hasOwn(updated.members, '__proto__'), true);
  assert.deepEqual(updated.members['__proto__'], [{project: 'billing', role: 'maintainer'}]);
  if (process.platform !== 'win32') assert.equal(statSync(oidc).mode & 0o777, 0o600);
  manageAccess('revoke', options);
  assert.deepEqual(JSON.parse(readFileSync(oidc)).members, {other: ['billing']});
});

test('access edits reject ambiguous stored memberships and invalid roles', () => {
  const projects = new Map([['billing', {}]]);
  const options = {subject: 'alice', project: 'billing', role: 'maintainer'};
  assert.throws(() => memberUpdate({members: {alice: ['billing', 'billing']}}, projects, 'grant', options),
    /Invalid OIDC membership/);
  assert.throws(() => memberUpdate({members: {}}, projects, 'grant', {...options, role: 'root'}),
    /Invalid membership/);
});
