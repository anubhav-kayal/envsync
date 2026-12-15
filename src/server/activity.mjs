// Activity events: who did what to which thing. Events never carry credentials or variable values.

export const publicationActions = ['scan.published', 'inventory.published', 'deployment.published'];

/**
 * @typedef {{
 *   actor: import('./principal.mjs').Principal, action: string,
 *   subject: {kind: string, id: string, label?: string}, detail?: Record<string, unknown>, address?: string | null,
 * }} ActivityEvent
 */

/** @returns {ActivityEvent} */
export function publicationEvent(principal, address, kind, id, detail = {}) {
  return {actor: principal, action: kind + '.published', subject: {kind, id}, detail, address: address ?? null};
}
