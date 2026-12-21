import {policies} from './people-schema.mjs';

// Migration 20: the vault. Environments of a project, the targets each one covers, and the values stored for it.
// Every row says which project it belongs to, and the row policies open only the project the request names
// (envsync.project). The startup scope lets the server see that a value exists, to know the key file is needed,
// which shows nothing a copy could use: a value is stored only sealed (AES-256-GCM, bound to its project,
// environment and name), and `size` is only how many bytes the plain value takes, to keep an environment within its limit.
// Deleting a project removes all of it through the foreign keys.
const project = "current_setting('envsync.project', true)";
const startup = "current_setting('envsync.startup', true) = 'on'";

const ofProject = table => policies(table, [
  ['read', 'SELECT', `project = ${project}`],
  ['add', 'INSERT', null, `project = ${project}`],
  ['change', 'UPDATE', `project = ${project}`, `project = ${project}`],
  ['remove', 'DELETE', `project = ${project}`],
]);

export const vaultSchema = `
CREATE TABLE IF NOT EXISTS envsync_environments (
  id text PRIMARY KEY,
  project text NOT NULL REFERENCES envsync_projects(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text NOT NULL CHECK (name <> '' AND char_length(name) <= 100),
  position integer NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project, slug)
);
CREATE TABLE IF NOT EXISTS envsync_environment_targets (
  project text NOT NULL REFERENCES envsync_projects(id) ON DELETE CASCADE,
  target text NOT NULL CHECK (target <> '' AND char_length(target) <= 200),
  environment_id text NOT NULL REFERENCES envsync_environments(id) ON DELETE CASCADE,
  scope text,
  PRIMARY KEY (project, target)
);
CREATE INDEX IF NOT EXISTS envsync_environment_targets_environment ON envsync_environment_targets(environment_id);
CREATE TABLE IF NOT EXISTS envsync_values (
  environment_id text NOT NULL REFERENCES envsync_environments(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[A-Za-z_][A-Za-z0-9_.-]{0,127}$'),
  project text NOT NULL REFERENCES envsync_projects(id) ON DELETE CASCADE,
  position integer NOT NULL,
  key_id text NOT NULL,
  sealed text NOT NULL,
  size integer NOT NULL CHECK (size > 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_id, key)
);
` + ofProject('envsync_environments') + ofProject('envsync_environment_targets') + policies('envsync_values', [
  ['read', 'SELECT', `project = ${project} OR ${startup}`],
  ['add', 'INSERT', null, `project = ${project}`],
  ['change', 'UPDATE', `project = ${project}`, `project = ${project}`],
  ['remove', 'DELETE', `project = ${project}`],
]);

const all = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
// For grants, startup checks and isolation checks. Only when the vault is on.
export const vaultTables = [
  {table: 'envsync_environments', policy: 'envsync_environments_read', since: 20, privileges: all, custom: true},
  {table: 'envsync_environment_targets', policy: 'envsync_environment_targets_read', since: 20, privileges: all, custom: true},
  {table: 'envsync_values', policy: 'envsync_values_read', since: 20, privileges: all, custom: true},
];
