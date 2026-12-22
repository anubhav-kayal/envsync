import {policies} from './people-schema.mjs';

// Migration 23: a deleted project leaves a tombstone, so its id is never used for a new project and the file credentials
// that still name it are refused. The row holds only the id and the time. Scopes that open it:
//   envsync.project      the project being deleted, or being made: that one id
//   envsync.seed         seeding the projects file, which skips a tombstoned id
//   envsync.tombstones   'check': startup asks which ids of the projects file are tombstoned
// Projects deleted before this migration get a tombstone from what was recorded then: the projects file ones marked
// deleted, and every `project.deleted` entry of the activity log (a project that exists again is left out).
const project = "current_setting('envsync.project', true)";
const seed = "current_setting('envsync.seed', true) = 'on'";
const check = "current_setting('envsync.tombstones', true) = 'check'";

export const tombstoneSchema = `
CREATE TABLE IF NOT EXISTS envsync_project_tombstones (
  project_id text PRIMARY KEY CHECK (project_id ~ '^[A-Za-z0-9_.-]{1,100}$'),
  deleted_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO envsync_project_tombstones(project_id, deleted_at)
  SELECT s.file_project_id, s.deleted_at FROM envsync_seeded_projects s
  WHERE s.deleted_at IS NOT NULL AND s.file_project_id ~ '^[A-Za-z0-9_.-]{1,100}$'
    AND NOT EXISTS (SELECT 1 FROM envsync_projects p WHERE p.id = s.file_project_id)
  ON CONFLICT (project_id) DO NOTHING;
INSERT INTO envsync_project_tombstones(project_id, deleted_at)
  SELECT a.subject_id, min(a.occurred_at) FROM envsync_activity a
  WHERE a.action = 'project.deleted' AND a.subject_kind = 'project' AND a.subject_id ~ '^[A-Za-z0-9_.-]{1,100}$'
    AND NOT EXISTS (SELECT 1 FROM envsync_projects p WHERE p.id = a.subject_id)
  GROUP BY a.subject_id
  ON CONFLICT (project_id) DO NOTHING;
` + policies('envsync_project_tombstones', [
  ['read', 'SELECT', `project_id = ${project} OR ${seed} OR ${check}`],
  ['add', 'INSERT', null, `project_id = ${project}`],
]);

// For grants, startup checks and isolation checks. Accounts mode only.
export const tombstoneTables = [
  {table: 'envsync_project_tombstones', policy: 'envsync_project_tombstones_read', since: 23, privileges: ['SELECT', 'INSERT'], custom: true},
];
