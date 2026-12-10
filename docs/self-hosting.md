# Self-hosted metadata preview

The service stores scan results and serves a configuration dashboard. It accepts only structured metadata. Secret values, provider credentials, and application source remain with the producer.

## Start the preview

1. Create `deploy/projects.local.json` as a JSON array. Each entry has an `id`, a `reader` token, and a different `writer` token. Generate each token with `openssl rand -hex 32`.
2. Set `POSTGRES_PASSWORD` to a random password and set `DATABASE_URL` to the corresponding PostgreSQL connection string using host `db` and database `envsync`. URL-encode the password if necessary.
3. Run `docker compose -f deploy/compose.yaml up --build` and visit `http://127.0.0.1:8080`. The Compose setup binds to loopback. For remote use, configure a trusted HTTPS reverse proxy and keep the backend listener private.
4. Enter the project ID and reader token. Reports appear after a writer publishes one.

The preview uses project-specific shared tokens supplied by the operator. It does not implement human SSO, individual audit identity, or database row-level security. Operate it inside one trust domain. Use a separate database migration identity for hardened deployments and grant the runtime only the necessary table privileges.

## Publish an observation

Create a report against an immutable commit in the application repository.

```sh
envsync doctor --ref HEAD --inventory inventory.json --json > report.json
envsync publish --address https://envsync.example.org --project billing --file report.json
```

Set the writer token in `ENVSYNC_PUBLISH_TOKEN` using the trusted runner's credential mechanism. The publisher accepts HTTPS and refuses redirects. For idempotent retries supply the same UUID through `--id`. The dashboard token has read permission and cannot submit reports.

The latest 50 reports per project are listed. The service deletes reports older than 30 days via an hourly task. To back up the metadata store, take an encrypted off-host PostgreSQL backup. Restore into a fresh database and validate project-scoped access before routing traffic to it. Keep credential configuration separately and rotate it when restoring from a suspected compromise.

To view the metadata graph, select a report and click a variable. The view lists observed source and target connections from that report. An absent connection can reflect limited scanner coverage.
