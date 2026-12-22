// Migration 22: backfill project ledgers. Before the fix that put a change to a project in the project's own activity page,
// an organization event about a project (made, renamed, a service key made or revoked, a member added) was recorded with no
// project, so it showed only in the organization's ledger. This gives each such row its project, when that project still
// exists and belongs to the row's organization. A deleted project has no ledger to show it in, and its `project.deleted`
// row never carries one. Running it again changes nothing: a row that has its project is not selected.
export const ledgerBackfillSchema = `
UPDATE envsync_activity AS a SET project = a.subject_id
WHERE a.project IS NULL AND a.subject_kind = 'project' AND a.action <> 'project.deleted' AND a.organization_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM envsync_projects p WHERE p.id = a.subject_id AND p.organization_id = a.organization_id);
`;
