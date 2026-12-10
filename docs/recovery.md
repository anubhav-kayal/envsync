# Back up and restore the metadata database

EnvSync stores reports, inventories, policies, and publication events in PostgreSQL. Provider data, provider credentials, and OIDC configuration have separate recovery procedures.

## Backup

Use a PostgreSQL maintenance identity authorized for the metadata database. Create a custom-format dump and encrypt it before copying it to protected off-host storage. Retain a copy of the configuration and recovery instructions separately. Use connection service definitions or secret injection to avoid putting credentials in command lines.

```sh
pg_dump --dbname=service=envsync-backup --format=custom --file=envsync.dump
```

## Restore drill

1. Provision an empty, isolated restore database. Never begin a drill by restoring into the serving database. Create the expected owner and restricted runtime role on the destination PostgreSQL cluster.
2. Restore the dump using the migration or recovery identity. Apply schema migrations for the intended EnvSync release and reinstall the restricted role grants if the backup did not include them.
3. Compare the counts of scan, inventory, audit, and policy records against the expected backup observation. A matching row count alone is insufficient. Read representative reports and inventories through the API.
4. Run the deployment smoke test and `scripts/check-isolation.mjs` against the restore. Verify that the runtime role cannot read another project's records. Review PostgreSQL and API logs for operational failures.
5. Record the backup age, restore duration, and access test outcomes. Remove the scratch database once the drill is complete. Keep the serving database unchanged until an actual recovery is approved.

```sh
pg_restore --dbname=service=envsync-restore --exit-on-error envsync.dump
```

For an incident, restore in isolation first and switch the application connection only after verifying the database and access scope. Review and revoke credentials separately if the incident involved access compromise.

The pilot recovery targets are a 24-hour recovery point and a four-hour recovery time. Measure both against your own backup cadence and infrastructure.

Use fresh synthetic data for routine drills. A restore test based on a disposable deployment should exercise at least one report, inventory snapshot, and project policy.

Compare project access with the same identity in the source and restored environments. If a grant or row policy is missing, correct it and repeat the drill before treating the recovery procedure as verified.

Retain the restore log and backup identifier with the runbook. Protect those records as internal operational metadata.
