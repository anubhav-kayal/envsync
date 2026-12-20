import {fakeServer} from './fake';

export const record = {id: 'billing', name: 'Billing', description: 'Invoices and receipts', organizationId: 'o1', workspaceId: 'w1', restricted: true, role: 'owner'};
const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
export const scans = [
  {id: 's2', revision: '8f3a2c1d9e0b7a6f5e4d3c2b1a09f8e7d6c5b4a3', receivedAt: at(4)},
  {id: 's1', revision: '1111111111111111111111111111111111111111', receivedAt: at(1440)},
];
export const report = {
  checks: [
    {key: 'DATABASE_URL', target: 'billing/development', status: 'present', evidence: [{file: 'src/db/client.ts', line: 12}]},
    {key: 'DATABASE_URL', target: 'billing/staging', status: 'present', evidence: [{file: 'src/db/client.ts', line: 12}]},
    {key: 'DATABASE_URL', target: 'billing/production', status: 'absent', evidence: [{file: 'src/db/client.ts', line: 12}, {file: 'worker/jobs/invoice.ts', line: 40}]},
    {key: 'REDIS_URL', target: 'billing/development', status: 'present', evidence: [{file: 'src/queue.ts', line: 6}]},
    {key: 'REDIS_URL', target: 'billing/production', status: 'unknown', evidence: []},
    {key: 'SENTRY_DSN', target: 'billing/development', status: 'present', evidence: []},
    {key: 'SENTRY_DSN', target: 'billing/staging', status: 'present', evidence: []},
    {key: 'SENTRY_DSN', target: 'billing/production', status: 'present', evidence: []},
  ],
  findings: [{rule: 'missing-required', target: 'billing/production', key: 'DATABASE_URL'}],
};

/** A signed-in server for one restricted project with two scans, three environments and a short ledger. */
export function projectServer(extra: Record<string, unknown> = {}) {
  return fakeServer({
    'GET /v1/projects/billing': record,
    'GET /v1/projects/billing/scans': {items: scans},
    'GET /v1/projects/billing/scans/s2': report,
    'GET /v1/projects/billing/scans/s1': {checks: [{key: 'PORT', target: 'billing/production', status: 'present', evidence: []}], findings: []},
    'GET /v1/projects/billing/audit-events': {items: [{occurredAt: scans[0]!.receivedAt, scanId: 's2'}]},
    ...extra,
  });
}
