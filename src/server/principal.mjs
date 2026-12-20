const clip = (value, size = 200) => String(value).slice(0, size);

/**
 * Who is acting, as recorded in activity. Never holds a credential: a file credential
 * is named by its role, a legacy OIDC session by its subject.
 * @typedef {{kind: 'file_credential' | 'oidc' | 'person', id: string, label: string}} Principal
 */

/** @param {'reader' | 'writer' | 'maintainer'} role @returns {Principal} */
export function filePrincipal(role) {
  return {kind: 'file_credential', id: role, label: role + ' credential'};
}

/** @param {string} subject @returns {Principal} */
export function oidcPrincipal(subject) {
  return {kind: 'oidc', id: clip(subject, 1024), label: clip(subject)};
}

/** @param {string} userId @param {string | undefined} name @returns {Principal} */
export function personPrincipal(userId, name) {
  return {kind: 'person', id: clip(userId, 1024), label: clip(name || 'A person')};
}
