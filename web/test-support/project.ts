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

const seen = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const sources = (status: string, reason?: string) => [{source: 'scan', status, ...(reason && {reason}), observedAt: seen(30)}];
const target = (name: string, status: string, reason?: string) => ({target: 'billing/' + name, status, ...(reason && {reason}), observedAt: seen(30), sources: sources(status, reason), disagree: false});
const cell = (name: string, status: 'present' | 'missing' | 'unknown', reason?: string) => ({status, summary: status[0]!.toUpperCase() + status.slice(1) + ' in 1 of 1', targets: [target(name, status, reason)], disagree: false});
/** What GET /v1/projects/billing/variables answers for the same report: three names against three environments. */
export const variables = {
  scan: {id: 's2', receivedAt: scans[0]!.receivedAt, revision: scans[0]!.revision},
  environments: ['development', 'production', 'staging'], olderCli: false, total: 3,
  items: [
    {key: 'DATABASE_URL', declared: true, state: 'missing', differs: true, attention: true,
      cells: {development: cell('development', 'present'), staging: cell('staging', 'present'), production: cell('production', 'missing')},
      findings: [{rule: 'missing-required', target: 'billing/production'}], referenceCount: 2,
      references: [{file: 'src/db/client.ts', line: 12, column: 1}, {file: 'worker/jobs/invoice.ts', line: 40, column: 1}]},
    {key: 'REDIS_URL', declared: true, state: 'unknown', differs: true, attention: true,
      cells: {development: cell('development', 'present'), staging: null, production: cell('production', 'unknown', 'no-inventory-for-scope')},
      findings: [], referenceCount: 1, references: [{file: 'src/queue.ts', line: 6, column: 1}]},
    {key: 'SENTRY_DSN', declared: true, state: 'present', differs: false, attention: false,
      cells: {development: cell('development', 'present'), staging: cell('staging', 'present'), production: cell('production', 'present')},
      findings: [], referenceCount: 0, references: []},
  ],
};

/** A signed-in server for one restricted project with two scans, three environments and a short ledger. */
export function projectServer(extra: Record<string, unknown> = {}) {
  return fakeServer({
    'GET /v1/projects/billing': record,
    'GET /v1/projects/billing/scans': {items: scans},
    'GET /v1/projects/billing/scans/s2': report,
    'GET /v1/projects/billing/scans/s1': {checks: [{key: 'PORT', target: 'billing/production', status: 'present', evidence: []}], findings: []},
    'GET /v1/projects/billing/policy': {version: 2, policy: {mode: 'blocking', blockingRules: ['missing-required', 'possible-secret-exposure']}},
    'GET /v1/projects/billing/variables': variables,
    'GET /v1/projects/billing/audit-events': {items: [{occurredAt: scans[0]!.receivedAt, scanId: 's2'}]},
    ...extra,
  });
}
