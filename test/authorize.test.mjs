import assert from 'node:assert/strict';
import test from 'node:test';
import {authorize, minimumRole, roles} from '../src/server/authorize.mjs';

// The published table, written out cell by cell on purpose: it is not derived from the code under test.
// Columns: owner, administrator, maintainer, consumer, viewer.
const published = {
  'organization.delete': [1, 0, 0, 0, 0], 'organization.transfer': [1, 0, 0, 0, 0], 'organization.second_factor_rule': [1, 0, 0, 0, 0],
  'administrator.manage': [1, 0, 0, 0, 0], 'factor.reset': [1, 0, 0, 0, 0], 'organization.address': [1, 0, 0, 0, 0],
  'people.manage': [1, 1, 0, 0, 0], 'organization.edit': [1, 1, 0, 0, 0], 'workspace.manage': [1, 1, 0, 0, 0], 'invitation.manage': [1, 1, 0, 0, 0],
  'project.restrict': [1, 1, 0, 0, 0], 'project.move': [1, 1, 0, 0, 0], 'project.delete': [1, 1, 0, 0, 0], 'activity.read_all': [1, 1, 0, 0, 0],
  'project.write': [1, 1, 1, 0, 0], 'environment.write': [1, 1, 1, 0, 0], 'values.write': [1, 1, 1, 0, 0], 'policy.write': [1, 1, 1, 0, 0],
  'service_key.manage': [1, 1, 1, 0, 0], 'project_activity.read': [1, 1, 1, 0, 0], 'report.publish': [1, 1, 1, 0, 0],
  'values.read': [1, 1, 1, 1, 0],
  'report.read': [1, 1, 1, 1, 1], 'readiness.read': [1, 1, 1, 1, 1], 'names.read': [1, 1, 1, 1, 1], 'policy.read': [1, 1, 1, 1, 1],
  'personal_key.manage': [1, 1, 1, 1, 1], 'handoff.create': [1, 1, 1, 1, 1],
};

test('every role and action pair matches the published table', () => {
  assert.deepEqual(roles, ['owner', 'administrator', 'maintainer', 'consumer', 'viewer']);
  assert.deepEqual(Object.keys(minimumRole).sort(), Object.keys(published).sort(), 'no action is missing from, or extra in, the table');
  let cells = 0;
  for (const [action, row] of Object.entries(published)) {
    roles.forEach((role, index) => {
      const expected = row[index] ? 'allow' : 'forbid';
      assert.equal(authorize({kind: 'person', role}, action, {project: 'billing'}), expected, role + ' / ' + action);
      cells++;
    });
  }
  assert.equal(cells, 28 * 5);
});

test('a person who cannot see the thing gets hide, the same whatever they ask for', () => {
  for (const action of Object.keys(published)) {
    assert.equal(authorize({kind: 'person', role: null}, action, {project: 'billing'}), 'hide', action);
  }
});

test('unknown actions, roles and callers are never allowed', () => {
  assert.equal(authorize({kind: 'person', role: 'owner'}, 'nothing.here'), 'signin');
  assert.equal(authorize({kind: 'person', role: 'owner'}, 'toString'), 'signin');
  assert.equal(authorize({kind: 'person', role: /** @type {any} */ ('root')}, 'report.read'), 'hide');
  assert.equal(authorize({kind: 'anonymous'}, 'report.read'), 'signin');
  assert.equal(authorize(/** @type {any} */ ({kind: 'access_key', role: 'owner'}), 'report.read'), 'signin');
  assert.equal(authorize(/** @type {any} */ (null), 'report.read'), 'signin');
});

test('a file credential does one job, on its own project only, and never reads values', () => {
  const allowed = {
    reader: ['report.read', 'readiness.read', 'names.read', 'policy.read'],
    writer: ['report.publish'],
    maintainer: ['policy.read', 'policy.write', 'project_activity.read'],
  };
  for (const [role, list] of Object.entries(allowed)) {
    const principal = /** @type {any} */ ({kind: 'file_credential', role, project: 'billing'});
    for (const action of Object.keys(published)) {
      const expected = list.includes(action) ? 'allow' : 'signin';
      assert.equal(authorize(principal, action, {project: 'billing'}), expected, role + ' / ' + action);
      assert.equal(authorize(principal, action, {project: 'other'}), 'signin', 'another project');
    }
    assert.equal(authorize(principal, 'report.read'), 'signin', 'no project named');
  }
});

test('an oidc.json member opens metadata and policy, never values, and never publishes', () => {
  for (const action of Object.keys(published)) {
    const viewer = authorize({kind: 'oidc', role: 'viewer'}, action);
    const maintainer = authorize({kind: 'oidc', role: 'maintainer'}, action);
    assert.equal(viewer, ['report.read', 'readiness.read', 'names.read', 'policy.read'].includes(action) ? 'allow' : 'signin', 'viewer / ' + action);
    assert.equal(maintainer, [...['report.read', 'readiness.read', 'names.read', 'policy.read'], 'policy.write', 'project_activity.read'].includes(action) ? 'allow' : 'signin', 'maintainer / ' + action);
    assert.equal(authorize({kind: 'oidc', role: null}, action), 'signin');
  }
  for (const action of ['values.read', 'values.write', 'report.publish']) {
    assert.equal(authorize({kind: 'oidc', role: 'maintainer'}, action), 'signin', action);
  }
});

test('a personal key is bounded by its owner\'s role now and by its permissions', () => {
  const actions = new Set(['report.read', 'report.publish', 'policy.write']);
  const key = role => /** @type {any} */ ({kind: 'key', keyKind: 'personal', role, actions});
  assert.equal(authorize(key('owner'), 'report.read'), 'allow');
  assert.equal(authorize(key('maintainer'), 'policy.write'), 'allow');
  // The owner of the key is only a viewer now: the key cannot do what the person cannot.
  assert.equal(authorize(key('viewer'), 'policy.write'), 'forbid');
  assert.equal(authorize(key('viewer'), 'report.read'), 'allow');
  // The key was never given this, however powerful its owner is.
  assert.equal(authorize(key('owner'), 'values.read'), 'forbid');
  assert.equal(authorize(key('owner'), 'project.delete'), 'forbid');
  // The owner lost sight of the project: it does not exist for the key either.
  assert.equal(authorize(key(null), 'report.read'), 'hide');
});

test('a service key reaches its own project only, at most as a maintainer, and only what it was given', () => {
  const key = actions => /** @type {any} */ ({kind: 'key', keyKind: 'service', project: 'billing', actions: new Set(actions)});
  assert.equal(authorize(key(['report.publish']), 'report.publish', {project: 'billing'}), 'allow');
  assert.equal(authorize(key(['report.publish']), 'report.publish', {project: 'other'}), 'hide');
  assert.equal(authorize(key(['report.publish']), 'report.publish'), 'hide');
  assert.equal(authorize(key(['report.publish']), 'report.read', {project: 'billing'}), 'forbid');
  // Even given by mistake, an administrator's action is out of a service key's reach.
  assert.equal(authorize(key(['project.delete', 'people.manage']), 'project.delete', {project: 'billing'}), 'forbid');
  assert.equal(authorize(key(['nothing.here']), 'nothing.here', {project: 'billing'}), 'signin');
});
