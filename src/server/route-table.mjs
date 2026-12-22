// The routes the server answers by hand, as one table. The routes made with createRouteRunner list themselves (see
// `routes` there), so together the two are every route; test/openapi-coverage.test.mjs holds docs/openapi.yaml to them.
// Each entry is "METHOD /path" with {name} for a captured segment. When you add a route to the server, add it here or
// to a runner, and describe it in docs/openapi.yaml: the test fails until you do.

/** Operations endpoints, described in docs/observability.md rather than the API description. */
export const operationalRoutes = ['GET /healthz', 'GET /readyz', 'GET /metrics'];

/** Answered in accounts.mjs, oidc.mjs, invitation-join.mjs and server.mjs. */
export const handRoutedRoutes = [
  'GET /v1/auth/methods', 'GET /v1/me/projects', 'GET /v1/auth/second', 'GET /v1/auth/oidc/pending',
  'GET /v1/me', 'PATCH /v1/me', 'PUT /v1/me/password', 'POST /v1/me/password', 'GET /v1/me/sessions', 'DELETE /v1/me/sessions',
  'DELETE /v1/me/sessions/{id}', 'POST /v1/me/identities/link', 'DELETE /v1/me/identities/{id}', 'POST /v1/me/reauth',
  'POST /auth/password', 'POST /auth/register', 'POST /auth/recover', 'POST /auth/logout', 'POST /auth/oidc/continue', 'POST /auth/oidc/link',
  'POST /auth/oidc/start', 'POST /auth/second', 'POST /auth/second/passkey', 'GET /auth/login', 'GET /auth/callback',
  'POST /v1/invitations/preview', 'POST /v1/invitations/accept',
];

/** Answered in server.mjs for one project, by file credential, access key or session. */
export const projectRoutes = [
  'GET /v1/projects/{project}/scans', 'POST /v1/projects/{project}/scans', 'GET /v1/projects/{project}/scans/{id}', 'GET /v1/projects/{project}/scans/{id}/graph',
  'GET /v1/projects/{project}/audit-events', 'GET /v1/projects/{project}/policy', 'PATCH /v1/projects/{project}/policy', 'GET /v1/projects/{project}/activity',
  'GET /v1/projects/{project}/inventory-snapshots', 'POST /v1/projects/{project}/inventory-snapshots', 'GET /v1/projects/{project}/inventory-snapshots/{id}',
  'GET /v1/projects/{project}/deployments', 'POST /v1/projects/{project}/deployments', 'GET /v1/projects/{project}/variables',
  'GET /v1/projects/{project}/environments', 'POST /v1/projects/{project}/environments', 'GET /v1/projects/{project}/environments/{environment}',
  'PATCH /v1/projects/{project}/environments/{environment}', 'DELETE /v1/projects/{project}/environments/{environment}',
  'GET /v1/projects/{project}/environments/{environment}/inventory', 'GET /v1/projects/{project}/environments/{environment}/values',
  'PATCH /v1/projects/{project}/environments/{environment}/values',
];
