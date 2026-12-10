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
