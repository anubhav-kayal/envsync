# Security

Report security issues privately to the repository maintainers. Use GitHub's private vulnerability reporting once enabled. Avoid public issue comments containing credentials or affected private repository details.

EnvSync analyzes repository data and inventory metadata. Even without values, key names, paths, and deployment scopes can be sensitive. Review the audience before publishing reports.

Run validation that reads a dotenv file only in a trusted process. Keep fork PR jobs read-only and without provider credentials. Use an independently reviewed, pinned copy of EnvSync, and keep inventory production and deployment enforcement on trusted runners.

This alpha has no independent security review.

EnvSync stores names and evidence. If the operator turns on the vault (`ENVSYNC_VAULT=true`), it also stores the values you put there, encrypted with a key kept outside the database. Reports, activity, metrics and logs never contain values. With the vault on, losing the key file loses the values, and a server that is fully compromised can read them. Get an independent review before storing real production values.

Back up the vault's database and its key file separately: the database holds only sealed values, so a stolen dump alone opens nothing, and keeping the key file with it removes that protection. A lost key file cannot be recovered. See [docs/vault-backup.md](docs/vault-backup.md) for backup, key loss, rotation (`rekey`) and a restore drill.
