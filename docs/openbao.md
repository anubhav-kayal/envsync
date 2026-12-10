# OpenBao metadata inventory

Run the collector on a trusted workstation or runner. Use a dedicated OpenBao KV v2 mount or prefix where each direct child path represents one application variable.

```hcl
path "kv/metadata/billing/production" {
  capabilities = ["list"]
}
```

Apply this policy to a short-lived credential and supply the credential to the collector through `ENVSYNC_PROVIDER_TOKEN`. The collector does not request the KV `data` endpoint. Configure an HTTPS base address with a trusted certificate.

```json
{
  "address": "https://bao.example.org",
  "mount": "kv",
  "prefix": "billing/production",
  "scope": "production"
}
```

```sh
envsync inventory --config collector.json > inventory.json
envsync doctor --environment production --inventory inventory.json
```

A listed path proves that metadata exists for that key. It does not prove the latest version is retrievable, unexpired, or usable. A missing prefix or nested listing produces incomplete coverage. The collector deliberately avoids inspecting data values or treating fields inside an arbitrary KV document as application keys.

Use OpenBao's native tooling for reads, injection, writes, audit, rollback, and key lifecycle. Keep workloads and collector credentials separate.

Treat inventory as confidential metadata. Only upload it to systems authorized to see the names of the keys and the deployment scope.

## Review version history

Version history requires a separate read capability on the protected key's **metadata** path. The inventory-only list policy intentionally cannot inspect individual versions.

```hcl
path "kv/metadata/billing/production/DB_URL" {
  capabilities = ["read"]
}
```

Supply the scoped token to EnvSync and request the key explicitly.

```sh
envsync history DB_URL --provider-config collector.json
```

The report contains a current version number, creation timestamps, and deletion or destruction state. It omits stored values and provider custom metadata. An available version is a provider metadata observation and does not establish that its credential still works.

For rotation or rollback, use the provider's native operation and rerun EnvSync history to review the resulting metadata. A rollback is subject to OpenBao policies and any check-and-set requirements.

## Verify against a test provider

Use a disposable OpenBao namespace with one known test key. Configure an inventory token with list permission only. Optionally configure a second token with read access to the test key's metadata only.

```sh
node scripts/smoke-openbao.mjs collector.json DB_URL
```

The smoke test takes `ENVSYNC_PROVIDER_TOKEN` for inventory and optional `ENVSYNC_HISTORY_TOKEN` for version metadata. It verifies the positive metadata capabilities and the negative permission boundary on value retrieval. Use the provider's trusted HTTPS certificate, or set `NODE_EXTRA_CA_CERTS` to its local CA certificate during a test.

For HashiCorp Vault KV v2, set `"provider": "vault"` and configure the same metadata endpoints and scoped permissions. The adapter uses the shared KV v2 HTTP interface. Provider-specific namespace headers and enterprise policies require separate integration testing.

## Restore a previous version

Run a metadata-only plan with the exact expected current version:

```sh
envsync rollback DB_URL --provider-config collector.json --version 1 --expect-current 2
```

The plan uses the same metadata read capability as version history. Explicitly add `--apply` and supply `ENVSYNC_OPERATION_TOKEN` to restore version 1 as a new version. The token needs metadata read and data read and update for the selected key. Keep this token separate from the inventory and history credentials.

EnvSync sends the historical payload directly to the provider as a check-and-set write. If another write changes the version first, the provider rejects the operation. EnvSync does not retry automatically. After a timeout or ambiguous response, inspect provider history before deciding whether to retry.

Applying a rollback brings values into the local CLI process temporarily. Run it on a trusted operator workstation or protected runner and keep provider audit enabled. Restoring a stored version does not undo upstream credential revocation. Use the CLI workflow in a controlled preview until it has received independent security review.

### Verify rollback in a disposable mount

Create two versions of a synthetic key. Set the metadata and operation credentials, then pass the first and second version numbers as arguments.

```sh
node scripts/smoke-rollback.mjs collector.json DB_URL 1 2
```

This check writes one new version and then attempts a stale retry, which must fail. Use a disposable key. The smoke test confirms readback of version metadata and never prints payloads.

A rollback affects the stored value only. Rotate or reissue the upstream credential using its owning integration when that is required.
