# Google Cloud and Azure inventories

Use an existing cloud CLI identity. EnvSync lists metadata and applies an explicit mapping from application keys to provider resource names. The mapping keeps unrelated resources outside the readiness scope.

## Google Cloud Secret Manager

Install the Google Cloud CLI and select the intended identity before collecting an inventory.

```json
{
  "provider": "gcp-secret-manager",
  "project": "billing-production",
  "scope": "production",
  "mapping": {"DATABASE_URL": "billing-database-url"}
}
```

Add a `location` for a regional inventory. The project identifier is explicit. Use an identity that can list Secret Manager resources and avoid granting secret-version access to the collector.

## Azure Key Vault

Use the Azure CLI with the metadata listing permission for the intended vault.

```json
{
  "provider": "azure-key-vault",
  "vault": "billing-production",
  "scope": "production",
  "mapping": {"DATABASE_URL": "billing-database-url"}
}
```

Add the subscription UUID when the CLI account has multiple subscriptions. Azure names are case-insensitive. A disabled item is unknown for readiness. The list excludes managed secrets.

## Run collection

```sh
envsync inventory --config cloud-inventory.json > inventory.json
envsync doctor --inventory inventory.json
```

A fresh complete inventory can report absence only for covered keys. The metadata cannot show which release reads a key or whether an existing value is valid. If a listing exceeds the local limit, use a narrower provider scope. Keep authentication and cloud CLI configuration outside the application checkout. Live setup against an actual project or vault must be verified by its operator.
