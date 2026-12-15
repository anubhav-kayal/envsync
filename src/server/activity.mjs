// Activity events: who did what to which thing. Events never carry credentials or variable values.

export const publicationActions = ['scan.published', 'inventory.published', 'deployment.published'];

/**
 * @typedef {{
 *   actor: import('./principal.mjs').Principal, action: string,
 *   subject: {kind: string, id: string, label?: string}, detail?: Record<string, unknown>, address?: string | null,
 * }} ActivityEvent
 */

/** The project policy changed from version `from` to `from + 1`; `changed` lists the keys touched, never values. */
export function policyEvent(principal, address, project, from, changed) {
  return {
    actor: principal, action: 'policy.updated', subject: {kind: 'policy', id: project},
    detail: {from, to: from + 1, changed}, address: address ?? null,
  };
}

/** @returns {ActivityEvent} */
export function publicationEvent(principal, address, kind, id, detail = {}) {
  return {actor: principal, action: kind + '.published', subject: {kind, id}, detail, address: address ?? null};
}
