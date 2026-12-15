# Contributing

Install Node 22 or newer and Git. Run `npm ci`, `npm run typecheck`, and `npm test` before submitting changes.

For a new source pattern, include a small fixture with its expected key and source location. Include a nearby negative example, such as a shadowed variable or a comment. Keep dynamic expressions unresolved unless the language semantics establish a literal key.

For a new policy rule, specify its evidence and severity. Test stale or incomplete inputs if they can affect the finding. Keep reports free of source excerpts and configuration values.

Use synthetic configuration in issues, examples, and tests. See [SECURITY.md](SECURITY.md) for private reports.

Before a release, run `npm run pack:cli` and `npm run check:cli`. The second command installs the archive into a temporary prefix and runs the first-use workflow there. The packaging step also writes a SHA-256 checksum.

Database tests need a disposable PostgreSQL server. Start one, for example `docker run --rm -d --name envsync-devtest-1 -e POSTGRES_PASSWORD=pw -p 127.0.0.1::5432 postgres:17`, then run `ENVSYNC_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:<port>/postgres npm run test:db` with the published port. The suite creates and drops its own databases and roles, but it needs a superuser, so never point it at a server you care about. `npm test` does not use it.
