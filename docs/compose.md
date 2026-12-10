# Docker Compose targets

Add a Compose file and service to a target in `envsync.json`.

```json
{
  "targets": [{
    "component": "billing",
    "environment": "production",
    "root": "services/billing",
    "scope": "billing-production",
    "schema": "schemas/billing.json",
    "compose": "compose.yaml",
    "service": "billing"
  }]
}
```

The inventory now describes inputs available to Compose for that target. An application key can map to a different Compose input.

```yaml
services:
  billing:
    environment:
      DB_URL: ${PAYMENT_DATABASE}
```

When the contract requires `DB_URL`, Doctor checks for `PAYMENT_DATABASE` in the inventory. JSON reports include the Compose file and service alongside the application reference. For a bare entry such as `- PORT`, Doctor checks the inventory for `PORT`.

Current coverage is limited to one file and the service's explicit `environment` field. Overrides, profiles, `env_file`, image defaults, literal values, and compound interpolation do not establish inventory presence. Unsupported bindings remain unknown. YAML aliases and duplicate keys cause input errors. A changed or removed protected binding is included in Guard policy results.
