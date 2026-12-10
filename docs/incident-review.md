# Configuration incident review

Use these commands with the same contracts and inventory used for release checks.

```sh
envsync impact DATABASE_URL --environment production --inventory inventory.json
envsync diagnose --environment production --inventory inventory.json --log sanitized.log
envsync history --events events.json --deployment failed-deployment.json
```

Impact reports references and target checks for one key. A source location identifies a dependency observation. It does not establish which code path executed.

Diagnose looks for two deterministic patterns at present. It can explain a potential Redis localhost fallback and a missing database URL error. Provide a locally sanitized log, restricted to the target being reviewed. Output includes rule identifiers, findings, and source evidence. It does not include snippets from the log.

History accepts an array of metadata-only events with a key, an ISO timestamp in `occurredAt`, and an optional `deploymentId`. Deployment input contains an `occurredAt` timestamp and optional `id`. The 30-minute lookback reports temporal proximity while an explicit matching deployment ID establishes a stronger association. Both require operator interpretation.

```json
[
  {
    "key": "DATABASE_URL",
    "occurredAt": "2026-12-09T12:45:00Z",
    "deploymentId": "pr-128"
  }
]
```

Deployment metadata can come from a provider export or CI job. Keep the raw provider events outside the report unless they have been separately reviewed and reduced to the metadata format above.

Export a JSON dependency graph with `envsync graph`. It contains typed nodes and source-to-variable, target-to-requirement, and Compose mapping edges.
