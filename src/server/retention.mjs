/**
 * The hourly job: expired rows in every project, then stale limit buckets. Each part runs even if
 * the other fails. Returns true when everything succeeded; `report` receives a safe message otherwise.
 * @param {{cleanup(options?: {accounts?: boolean}): Promise<unknown>, limits: {prune(): Promise<unknown>}}} store
 * @param {(message: string) => void} report
 * @param {{accounts?: boolean, handoffs?: {sweep(): Promise<unknown>}}} options accounts mode also removes expired sessions and challenges, and erases expired handoffs
 */
export async function runRetention(store, report = console.error, options = {}) {
  const results = await Promise.allSettled([store.cleanup(options), store.limits.prune(), ...(options.handoffs ? [options.handoffs.sweep()] : [])]);
  const failed = results.some(result => result.status === 'rejected');
  if (failed) report('EnvSync retention job failed.');
  return !failed;
}
