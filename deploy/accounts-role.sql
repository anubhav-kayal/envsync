-- Creates the restricted role the server runs as, or resets its password. Run by the `role` service of
-- compose.accounts.yaml as the database owner; safe to run again. The role has no ownership, is not a
-- superuser and cannot bypass row policies. `migrate` grants it table access.
SELECT format(
  CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'envsync_runtime')
    THEN 'ALTER ROLE envsync_runtime LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE'
    ELSE 'CREATE ROLE envsync_runtime LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE' END,
  :'password') \gexec
