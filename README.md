# EnvSync

EnvSync connects JavaScript, TypeScript, and Python environment references to per-target configuration contracts and inventory evidence. It runs locally with Git and Node 22 or newer.

```sh
npm ci
npm test
node src/cli.mjs --help
```

Build and install the CLI from a checkout:

```sh
npm ci
npm run pack:cli
npm install --global ./artifacts/envsync-0.1.0.tgz
envsync --help
```

Run the CLI from the root of the repository being analyzed. If EnvSync lives in a separate checkout, use the absolute path to its `src/cli.mjs`.

```sh
envsync init
envsync trace DATABASE_URL
envsync doctor --inventory inventory.json --json
envsync validate --component app --environment development --dotenv .env
envsync guard --base BASE_SHA --head HEAD_SHA --inventory inventory.json --block
```

`init` drafts `envsync.json` and `env.schema.json`, guessing types from variable names. Review the types and required keys and define separate targets for each deployment. Each target declares a component, environment, repository-relative source root, schema path, and inventory scope. The current validator supports object schemas with string, integer, and boolean properties, required keys, string length/URI validation, and integer bounds.

An inventory contains only a scope, ISO timestamp, completeness flag, and key names. Generate one in a trusted job or provide one explicitly for local analysis.

```json
{
  "scope": "production",
  "observedAt": "2026-12-09T00:00:00Z",
  "complete": true,
  "keys": ["DATABASE_URL"]
}
```

Use a fresh observation timestamp. Missing scopes, stale snapshots, and partial inventories without the requested key produce unknown readiness, and the report names the reason. Snapshots older than 24 hours are stale. Pass `--max-age HOURS` to change that limit. `diff` compares captured snapshots as historical observations.

For PR checks, fetch both commits and invoke a pinned EnvSync executable from a trusted location. Treat the revisions as data. Do not install or run code from a PR in a job with secrets. Share key inventories only with authorized readers. Run deployment enforcement from a trusted workflow. Guard blocks newly missing required keys and changes to protected target mappings or requirements when explicitly enabled. Undeclared references and potential public exposure remain advisory.

This is an alpha for the local and CI workflow. The current scanner supports common literal `process.env` and `import.meta.env` patterns and basic destructuring. Dynamic accesses are reported as unresolved. Explicit [Compose deployment mappings](docs/compose.md) are supported. Provider connectors and dashboard functionality are future increments.

Copy the [GitHub Actions Guard template](integrations/github/README.md) to run the check using a separately pinned EnvSync checkout and base-branch policy.

The [self-hosting preview](docs/self-hosting.md) adds a PostgreSQL-backed report dashboard. The [OpenBao collector](docs/openbao.md) supplies key-presence observations without fetching values.

Use [validated runtime injection](docs/runtime.md) to pass an explicit target's values directly to a child command.

EnvSync stores names and evidence by default. An operator can opt in to the vault (`ENVSYNC_VAULT=true`, with accounts, a key file and row-level security), which also stores the values people save, sealed with a key kept outside the database. Reports, activity, metrics and logs never hold a value; a lost key file loses the values it sealed; and a fully compromised server can read them. See [Vault backup and key loss](docs/vault-backup.md) and [SECURITY.md](SECURITY.md) before storing real values, and [the vault from the command line](docs/vault-cli.md) for `pull`, `push`, `run --pull` and `search`.

See [scanner coverage](docs/scanners.md) for supported source and deployment patterns.

### Try the CLI

Run `npm run demo:cli` from this checkout to see Guard block a configuration change and pass after the inventory is updated. The demo uses a temporary Git repository and synthetic metadata.

### First report

Run these commands in the application repository after installing the CLI.

```sh
envsync doctor
envsync init
envsync trace DATABASE_URL
envsync validate --component app --environment development --dotenv .env
```

Doctor can discover references before setup. Init drafts the schema and development target. Review the draft to decide which variables are required and which deployment environments to check. Drafts deliberately leave required choices to the application owner.

For an immutable scan, pass `--ref HEAD`. JSON output is available for automation. Run any command with `--help` to see its flags.

The dashboard is optional. A project can run local analysis and Guard without accounts or a server.

Use [inventory drift review](docs/drift.md) to compare metadata snapshots and document intentional differences.

Use [AWS Secrets Manager inventory](docs/aws.md) or [OpenBao and Vault inventory](docs/openbao.md) to supply metadata from an existing provider.

[Google Cloud and Azure inventories](docs/cloud-inventory.md) support explicit key mappings without fetching values.

## License

EnvSync is licensed under the [Apache License, Version 2.0](LICENSE).
