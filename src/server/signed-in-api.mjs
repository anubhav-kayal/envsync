import {postgresKeys} from './access-keys.mjs';
import {combineRoutes} from './api-routes.mjs';
import {createFactorApi} from './factor-api.mjs';
import {createFind, createFindApi, postgresVisibility} from './find.mjs';
import {createProjectPeopleApi, postgresProjectPeople} from './project-people.mjs';
import {createHandoffApi} from './handoff-api.mjs';
import {postgresHandoffs} from './handoffs.mjs';
import {createInvitationApi} from './invitation-api.mjs';
import {createJoinApi} from './invitation-join.mjs';
import {postgresInvitations} from './invitations.mjs';
import {createKeyApi} from './key-api.mjs';
import {createOrganizationApi} from './organization-api.mjs';
import {postgresProjectAccess} from './project-access.mjs';
import {createProjectApi} from './project-api.mjs';
import {postgresMembers} from './org-members.mjs';
import {createSecurityApi, postgresSecurityRecord} from './security-record.mjs';
import {postgresOrganizations} from './organizations.mjs';
import {postgresProjects} from './projects.mjs';
import {createWorkspaceApi} from './workspace-api.mjs';
import {postgresWorkspaces} from './workspaces.mjs';

/**
 * Every route for signed-in people that works on organizations: the organizations, their people, workspaces and projects.
 * Accounts mode only. `store` is the PostgreSQL store.
 * `factors` and `people` serve the second-factor routes.
 * @param {{store: any, sessions: any, origin: string, trustedProxies?: any, limits?: any, factors?: any, people?: any, stored?: any, publicHandoff?: boolean}} options
 * `publicHandoff` lets a handoff be made without an account (ENVSYNC_PUBLIC_HANDOFF).
 * `stored` reads the names a vault environment holds, so Find sees them; leave it out without the vault.
 */
export function createSignedInApi({store, sessions, origin, trustedProxies, factors = undefined, people = undefined, stored = undefined, publicHandoff = false}) {
  const shared = {sessions, origin, trustedProxies, limits: store.limits, factors};
  const invitations = postgresInvitations(store);
  return combineRoutes(
    createOrganizationApi({data: postgresOrganizations(store), members: postgresMembers(store), ...shared}),
    createInvitationApi({data: invitations, ...shared}),
    createJoinApi({data: invitations, limits: store.limits, ...shared}),
    ...(factors && people ? [createFactorApi({factors, people, ...shared})] : []),
    createHandoffApi({data: postgresHandoffs(store), keys: postgresKeys(store), publicCreate: publicHandoff, ...shared}),
    createKeyApi({data: postgresKeys(store), ...shared}),
    createSecurityApi({data: postgresSecurityRecord(store), ...shared}),
    createWorkspaceApi({data: postgresWorkspaces(store), ...shared}),
    createProjectApi({data: postgresProjects(store), access: postgresProjectAccess(store), ...shared}),
    createProjectPeopleApi({data: postgresProjectPeople(store), ...shared}),
    createFindApi({data: createFind({visible: postgresVisibility(store), store, stored}), ...shared}),
  );
}
