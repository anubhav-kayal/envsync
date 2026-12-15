/**
 * The hourly job: expired rows in every project, then stale limit buckets. Each part runs even if
 * the other fails. Returns true when everything succeeded; `report` receives a safe message otherwise.
 * @param {{cleanup(): Promise<unknown>, limits: {prune(): Promise<unknown>}}} store
 * @param {(message: string) => void} report
 */
export async function runRetention(store, report = console.error) {
  const results = await Promise.allSettled([store.cleanup(), store.limits.prune()]);
  const failed = results.some(result => result.status === 'rejected');
  if (failed) report('EnvSync retention job failed.');
  return !failed;
}
