# AWS Secrets Manager inventory

EnvSync uses the AWS CLI v2 and its existing credential chain for metadata collection. The token used for OpenBao is unrelated. Configure the AWS identity outside application source and give it permission to list Secrets Manager metadata in the intended account and region.

```json
{
  "provider": "aws-secrets-manager",
  "region": "us-east-1",
  "prefix": "billing/production/",
  "scope": "production",
  "profile": "engineering-readonly"
}
```

`profile` is optional. Use `envsync inventory --config aws-inventory.json` and pass the resulting snapshot to Doctor or Guard. Each direct name under the prefix corresponds to one application input. For example, `billing/production/DATABASE_URL` maps to `DATABASE_URL`. A multi-key JSON payload cannot be inferred from its name.

The adapter calls `ListSecrets` and never invokes `GetSecretValue`. Use `secretsmanager:ListSecrets` in the collector policy. Exercise care with the resulting role: the service's listing capability can reveal metadata outside a local name filter. Put the collector in a suitable trust boundary and restrict report distribution.

Inventory is based on the returned listing, which can lag recent changes. A response that reaches the item cap or contains an unmappable name is treated as incomplete. Before deployment, review provider freshness and use a trusted workflow with the expected account and region.

Use the underlying AWS provider for version operations and credential delivery. No AWS credentials are stored by EnvSync.

For CI, run inventory collection only in a trusted job with the intended AWS workload identity. A separate repository analysis job can accept the key list when it is authorized to see it. The [GitLab integration](../integrations/gitlab/README.md) shows how to keep fork merge requests independent of production credentials.

## Trigger an existing rotation

Review the requested scope first:

```sh
envsync rotate DB_URL --provider-config aws-inventory.json
```

The plan calls `DescribeSecret` and verifies that rotation is already enabled. It does not change the secret or define a schedule. The target name is derived from the configured prefix and key.

On a trusted operator workstation, explicitly apply with a unique UUID:

```sh
envsync rotate DB_URL --provider-config aws-inventory.json --apply --request-id 00fd15a5-7c83-4848-9f77-eb0ec21bd638
```

Use a separate operator identity with `secretsmanager:DescribeSecret` and `secretsmanager:RotateSecret` on the intended secret. Verify the AWS account, region, and profile before applying. AWS owns rotation, including any Lambda or managed-service work. EnvSync reports the request as accepted, not the credential as rotated. Check AWS events and stages for completion.

Keep the request ID for reconciliation if the command fails to confirm a response. Do not submit a new rotation with a different ID while the prior request may still be in progress. Verify configuration and permissions in a disposable AWS test environment before enabling the command in operations workflows.
