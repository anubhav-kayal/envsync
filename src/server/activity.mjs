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

const word = /^[a-z][a-z0-9_]{0,31}$/;
const actionName = /^[a-z][a-z0-9_]{0,31}(?:\.[a-z][a-z0-9_]{0,31}){0,3}$/;

/**
 * Reads the filters of an activity listing. Returns null for anything malformed, so the
 * server can answer 400 instead of guessing.
 * @param {URLSearchParams} params
 * @returns {{limit: number, before: string | null, action: string | null, actorKind: string | null,
 *   since: string | null, until: string | null} | null}
 */
export function parseActivityQuery(params) {
  const known = new Set(['limit', 'before', 'action', 'actor', 'since', 'until']);
  for (const name of params.keys()) if (!known.has(name)) return null;
  const one = name => {
    const values = params.getAll(name);
    return values.length > 1 ? undefined : values[0] ?? null;
  };
  const [limit, before, action, actor, since, until] = ['limit', 'before', 'action', 'actor', 'since', 'until'].map(one);
  if ([limit, before, action, actor, since, until].includes(undefined)) return null;
  if (limit !== null && !/^\d{1,3}$/.test(limit)) return null;
  const size = limit === null ? 50 : Number(limit);
  if (size < 1 || size > 100) return null;
  if (before !== null && !/^\d{1,18}$/.test(before)) return null;
  if (action !== null && !actionName.test(action)) return null;
  if (actor !== null && !word.test(actor)) return null;
  const time = value => {
    if (value === null) return null;
    const parsed = Date.parse(value);
    // Years 2000 to 2100 only, so a nonsense bound cannot overflow the database timestamp.
    return /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) && parsed > 9.4e11 && parsed < 4.1e12
      ? new Date(parsed).toISOString() : false;
  };
  const from = time(since);
  const to = time(until);
  if (from === false || to === false || (from && to && from > to)) return null;
  return {limit: size, before, action, actorKind: actor, since: from, until: to};
}

/** The public shape of a stored activity row. */
export function activityItem(row) {
  return {
    id: String(row.id), occurredAt: row.occurredAt,
    actor: {kind: row.actorKind, id: row.actorId, label: row.actorLabel},
    action: row.action,
    subject: {kind: row.subjectKind, id: row.subjectId, ...(row.subjectLabel ? {label: row.subjectLabel} : {})},
    detail: row.detail,
    ...(row.address ? {address: row.address} : {}),
  };
}

/**
 * Records an event of an organization (no project) in the transaction that makes the change, so the two
 * commit together or neither does. `client` must have the organization scope set.
 * @param {import('pg').PoolClient} client
 * @param {string} organizationId
 * @param {ActivityEvent} event
 */
export function recordOrganizationEvent(client, organizationId, event) {
  const {actor, action, subject, detail = {}, address = null} = event;
  // A change to a project also shows in that project's own ledger. A deleted project has none left to show it in.
  const project = subject.kind === 'project' && action !== 'project.deleted' ? subject.id : null;
  return client.query(`INSERT INTO envsync_activity(organization_id, project, user_id, actor_kind, actor_id, actor_label, action,
      subject_kind, subject_id, subject_label, detail, address)
    VALUES ($1, $12, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
  [organizationId, actor.kind === 'person' ? actor.id : null, actor.kind, actor.id, actor.label, action,
    subject.kind, subject.id, subject.label ?? null, detail, address, project]);
}

/**
 * Records an event of a person's own account (a key made, a second factor reset) in their security record: a row with no
 * organization and no project, which only that person reads. `client` must have their user scope, or a reset of them, set.
 * @param {import('pg').PoolClient | {query(sql: string, args?: unknown[]): Promise<unknown>}} client
 * @param {string} userId the person whose record it is
 * @param {ActivityEvent} event
 */
export function recordAccountEvent(client, userId, event) {
  const {actor, action, subject, detail = {}, address = null} = event;
  return client.query(`INSERT INTO envsync_activity(organization_id, project, user_id, actor_kind, actor_id, actor_label, action,
      subject_kind, subject_id, subject_label, detail, address)
    VALUES (NULL, NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [userId, actor.kind, actor.id, actor.label, action, subject.kind, subject.id, subject.label ?? null, detail, address]);
}

/**
 * Records an event of a project (a stored value read, an environment made) in the transaction that makes the change.
 * `client` must have the project scope set. The row also names the project's organization, so the organization's
 * ledger shows it. Never put a value in `detail`.
 * @param {import('pg').PoolClient} client
 * @param {string} project
 * @param {ActivityEvent} event
 */
export function recordProjectEvent(client, project, event) {
  const {actor, action, subject, detail = {}, address = null} = event;
  return client.query(`INSERT INTO envsync_activity(organization_id, project, user_id, actor_kind, actor_id, actor_label, action,
      subject_kind, subject_id, subject_label, detail, address)
    SELECT (SELECT organization_id FROM envsync_projects WHERE id = $1), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11`,
  [project, actor.kind === 'person' ? actor.id : null, actor.kind, actor.id, actor.label, action,
    subject.kind, subject.id, subject.label ?? null, detail, address]);
}
