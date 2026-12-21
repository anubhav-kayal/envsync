import {parseActivityQuery, activityItem} from './activity.mjs';
import {createRouteRunner} from './api-routes.mjs';

/**
 * A person's own security record: the events of their account, such as a personal key made or revoked and a second factor
 * reset. Rows have no organization and no project, and only that person reads them, newest first.
 * @param {{within<T>(settings: Record<string, string>, work: (client: import('pg').PoolClient) => Promise<T>): Promise<T>}} store
 */
export function postgresSecurityRecord(store) {
  return {
    /** @param {string} userId @param {{limit: number, before: string | null, action: string | null, actorKind: string | null, since: string | null, until: string | null}} filter */
    list: (userId, {limit, before, action, actorKind, since, until}) => store.within({'envsync.user': userId}, async client => {
      const {rows} = await client.query(`SELECT id, occurred_at AS "occurredAt", actor_kind AS "actorKind", actor_id AS "actorId", actor_label AS "actorLabel", action,
          subject_kind AS "subjectKind", subject_id AS "subjectId", subject_label AS "subjectLabel", detail, address
        FROM envsync_activity
        WHERE organization_id IS NULL AND project IS NULL AND user_id = $1 AND ($2::bigint IS NULL OR id < $2) AND ($3::text IS NULL OR action = $3)
          AND ($4::text IS NULL OR actor_kind = $4) AND ($5::timestamptz IS NULL OR occurred_at >= $5) AND ($6::timestamptz IS NULL OR occurred_at <= $6)
        ORDER BY id DESC LIMIT $7`, [userId, before, action, actorKind, since, until, limit + 1]);
      const page = rows.slice(0, limit);
      return {items: page, next: rows.length > limit ? String(page[page.length - 1].id) : null};
    }),
  };
}

/** GET /v1/me/security: the signed-in person's own record, with the same filters as an organization's activity. */
export function createSecurityApi({data, sessions, origin, trustedProxies, limits, factors = undefined}) {
  const routes = [
    {method: 'GET', pattern: /^\/v1\/me\/security$/, body: false, async run({userId, query, done, fail}) {
      const filter = parseActivityQuery(query);
      if (!filter) return fail(400, 'Invalid activity filter', 'filter');
      const page = await data.list(userId, filter);
      done(200, {items: page.items.map(activityItem), next: page.next});
    }},
  ];
  return createRouteRunner({routes, sessions, origin, trustedProxies, limits, factors});
}
