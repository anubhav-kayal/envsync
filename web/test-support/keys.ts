import type {AccessKey} from '../src/types';
import {fakeServer} from './fake';

export const active: AccessKey = {id: 'k1', hint: 'esk1_AbCd', name: 'Pipeline', kind: 'personal', project: null, permissions: ['reports:write'], state: 'active',
  expiresAt: '2027-03-01T23:59:59Z', lastUsedAt: '2026-12-20T10:00:00Z', createdAt: '2026-12-01T09:00:00Z'};
export const old: AccessKey = {...active, id: 'k2', hint: 'esk1_WxYz', name: 'Old laptop', permissions: ['reports:read', 'policy:write'], state: 'revoked', expiresAt: null, lastUsedAt: null};
export const secret = 'esk1_' + 'Q'.repeat(43);

/** A server with two personal keys and two service keys on one project; `extra` adds or replaces routes. */
export function keysServer(extra: Record<string, unknown> = {}) {
  return fakeServer({
    'GET /v1/me/keys': {items: [active, old]},
    'GET /v1/projects/billing/keys': {items: [{...active, id: 's1', name: 'Deploy', kind: 'service', project: 'billing'}]},
    ...extra,
  });
}
