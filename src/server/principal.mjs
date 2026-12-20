const clip = (value, size = 200) => String(value).slice(0, size);

/**
 * Who is acting, as recorded in activity. Never holds a credential: a file credential
 * is named by its role, a legacy OIDC session by its subject.
 * @typedef {{kind: 'file_credential' | 'oidc' | 'person' | 'access_key' | 'operator', id: string, label: string}} Principal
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

/** An access key, named by its id and the name it was given. The key itself is never recorded. @param {string} id @param {string} name @returns {Principal} */
export function keyPrincipal(id, name) {
  return {kind: 'access_key', id: clip(id, 1024), label: clip('Key ' + name)};
}
