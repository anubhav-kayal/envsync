import {fakeServer} from './fake';

export const acme = {id: 'o1', address: 'acme', name: 'Acme Sample', role: 'owner'};
export const checks = (...statuses: ('present' | 'absent' | 'unknown')[]) => ({checks: statuses.map((status, index) => ({key: 'K' + index, target: 'a/production', status, evidence: []})), findings: []});

/** A signed-in server with one organization, two workspaces and projects whose reports differ. */
export function directoryServer(extra: Record<string, unknown> = {}, organizations: unknown[] = [acme]) {
  return fakeServer({
    'GET /v1/organizations': {items: organizations},
    'GET /v1/organizations/o1/workspaces': {items: [{id: 'w1', name: 'Payments', description: 'Billing services', role: 'owner'}, {id: 'w2', name: 'Platform', description: '', role: 'owner'}]},
    'GET /v1/workspaces/w1/projects': {items: [
      {id: 'ready', name: 'Ledger', description: '', restricted: false}, {id: 'broken', name: 'Billing', description: 'Invoices', restricted: true}]},
    'GET /v1/workspaces/w2/projects': {items: [{id: 'bare', name: 'Gateway', description: '', restricted: false}]},
    'GET /v1/projects/ready/scans': {items: [{id: 's1', receivedAt: new Date(Date.now() - 3600_000).toISOString()}]},
    'GET /v1/projects/ready/scans/s1': checks('present'),
    'GET /v1/projects/broken/scans': {items: [{id: 's2', receivedAt: new Date(Date.now() - 240_000).toISOString()}]},
    'GET /v1/projects/broken/scans/s2': checks('present', 'absent', 'absent', 'unknown'),
    'GET /v1/projects/bare/scans': {items: []},
    ...extra,
  });
}
