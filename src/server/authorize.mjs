// One pure function decides whether a caller may do something. It reads no database and no request:
// whoever calls it resolves the caller's role first, so the rules can be read and tested in one place.

/** The five roles, most powerful first. Organization roles (owner, administrator) and workspace roles (maintainer, consumer, viewer) share one scale. */
export const roles = ['owner', 'administrator', 'maintainer', 'consumer', 'viewer'];

/** The least powerful role that may do each action; every role above it may too. This is the published table. */
export const minimumRole = Object.freeze({
  // Owner only.
  'organization.delete': 'owner', 'organization.transfer': 'owner', 'organization.second_factor_rule': 'owner',
  'administrator.manage': 'owner', 'factor.reset': 'owner', 'organization.address': 'owner',
  // Administrators.
  'people.manage': 'administrator', 'organization.edit': 'administrator', 'workspace.manage': 'administrator', 'invitation.manage': 'administrator',
  'project.restrict': 'administrator', 'project.move': 'administrator', 'project.delete': 'administrator',
  'activity.read_all': 'administrator',
  // Maintainers.
  'project.write': 'maintainer', 'environment.write': 'maintainer', 'values.write': 'maintainer', 'policy.write': 'maintainer',
  'service_key.manage': 'maintainer', 'project_activity.read': 'maintainer', 'report.publish': 'maintainer',
  // Consumers read stored values (after Verify).
  'values.read': 'consumer',
  // Everyone who can see the project.
  'report.read': 'viewer', 'readiness.read': 'viewer', 'names.read': 'viewer', 'policy.read': 'viewer',
  'personal_key.manage': 'viewer', 'handoff.create': 'viewer',
});

/** What a decision means to the caller of the server: allow, 404, 403 or 401. */
export const decisions = Object.freeze({allow: 'allow', hide: 'hide', forbid: 'forbid', signin: 'signin'});

// A file credential does one job. A reader opens reports, a writer publishes them, a maintainer edits policy.
const fileActions = {
  reader: ['report.read', 'readiness.read', 'names.read', 'policy.read'],
  writer: ['report.publish'],
  maintainer: ['policy.read', 'policy.write', 'project_activity.read'],
};

// An `oidc.json` membership opens metadata and policy, never stored values, and never publishes.
const oidcActions = {
  viewer: ['report.read', 'readiness.read', 'names.read', 'policy.read'],
  maintainer: ['report.read', 'readiness.read', 'names.read', 'policy.read', 'policy.write', 'project_activity.read'],
};

/**
 * @typedef {'owner' | 'administrator' | 'maintainer' | 'consumer' | 'viewer'} Role
 * @typedef {{kind: 'anonymous'}
 *   | {kind: 'person', role: Role | null}
 *   | {kind: 'file_credential', role: 'reader' | 'writer' | 'maintainer', project: string}
 *   | {kind: 'oidc', role: 'viewer' | 'maintainer' | null}
 *   | {kind: 'key', keyKind: 'personal', role: Role | null, actions: Set<string>}
 *   | {kind: 'key', keyKind: 'service', project: string, actions: Set<string>}} Principal
 */

/**
 * Decides one action. `person.role` is the person's role on the thing in question, or null when it is not
 * visible to them. A person who cannot see something gets `hide` (answer 404, exactly as for something that does
 * not exist), one who can see it but lacks the role gets `forbid` (403). A file credential or an `oidc.json`
 * member that may not do it gets `signin` (401), which is what every such failure has always answered.
 * An access key is allowed only what its permissions open (`actions`) and its holder could do: a personal key
 * is bounded by its owner's role now, a service key by its own project and the maintainer role. A key
 * that is not allowed gets forbid when it is lacking a permission or a role, and hide when the project is not its own.
 * An unknown action or kind of caller is never allowed.
 * @param {Principal} principal
 * @param {string} action
 * @param {{project?: string}} [resource]
 * @returns {'allow' | 'hide' | 'forbid' | 'signin'}
 */
export function authorize(principal, action, resource = {}) {
  const needed = Object.hasOwn(minimumRole, action) ? minimumRole[action] : undefined;
  if (!needed || !principal) return decisions.signin;
  if (principal.kind === 'file_credential') {
    const same = resource.project !== undefined && resource.project === principal.project;
    return same && Object.hasOwn(fileActions, principal.role) && fileActions[principal.role].includes(action) ? decisions.allow : decisions.signin;
  }
  if (principal.kind === 'oidc') {
    return principal.role && Object.hasOwn(oidcActions, principal.role) && oidcActions[principal.role].includes(action) ? decisions.allow : decisions.signin;
  }
  if (principal.kind === 'person') {
    const have = roles.indexOf(/** @type {string} */ (principal.role));
    if (!principal.role || have < 0) return decisions.hide;
    return have <= roles.indexOf(needed) ? decisions.allow : decisions.forbid;
  }
  if (principal.kind === 'key') {
    const need = roles.indexOf(needed);
    if (principal.keyKind === 'service') {
      if (resource.project === undefined || resource.project !== principal.project) return decisions.hide;
      return principal.actions.has(action) && need >= roles.indexOf('maintainer') ? decisions.allow : decisions.forbid;
    }
    const have = roles.indexOf(/** @type {string} */ (principal.role));
    if (!principal.role || have < 0) return decisions.hide;
    return principal.actions.has(action) && have <= need ? decisions.allow : decisions.forbid;
  }
  return decisions.signin;
}
