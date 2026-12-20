import {acme} from './directory';
import {fakeServer} from './fake';

export const everyone = [
  {userId: 'u1', name: 'Ola Owner', email: 'owner@example.test', role: 'owner'},
  {userId: 'u2', name: 'Bea Admin', email: 'admin@example.test', role: 'administrator'},
  {userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'member'},
  {userId: 'u4', name: 'Di Sample', email: 'di@example.test', role: 'member'},
];
export const spaces = {items: [{id: 'w1', name: 'Payments', description: '', role: 'owner'}, {id: 'w2', name: 'Platform', description: '', role: 'owner'}]};
export const open = {id: 'i1', role: 'member', workspaceId: 'w1', workspaceRole: 'consumer', uses: 1, maxUses: 3, expiresAt: '2026-12-30T10:00:00Z', createdAt: '2026-12-20T09:00:00Z', createdByName: 'Ola Owner', status: 'open'};
export const spent = {...open, id: 'i2', workspaceId: null, workspaceRole: null, uses: 1, maxUses: 1, status: 'used'};

/** A server with one organization, four people, two workspaces and two invitations; `org` changes the asker's role. */
export function peopleServer(extra: Record<string, unknown> = {}, org: unknown = acme) {
  return fakeServer({
    'GET /v1/organizations': {items: [org]},
    'GET /v1/organizations/o1/members': {items: everyone},
    'GET /v1/organizations/o1/workspaces': spaces,
    'GET /v1/organizations/o1/invitations': {items: [open, spent]},
    'GET /v1/organizations/o1/members/u3/service-keys': {items: []},
    'GET /v1/organizations/o1/members/u4/service-keys': {items: []},
    'GET /v1/workspaces/w1/members': {items: [{userId: 'u3', name: 'Cy Sample', email: 'cy@example.test', role: 'consumer'}]},
    'GET /v1/workspaces/w2/members': {items: []},
    ...extra,
  });
}
