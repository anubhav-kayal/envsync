# Observe the metadata service

The metadata service provides liveness at `/healthz` and PostgreSQL readiness at `/readyz`. Neither endpoint returns project data or database error details.

Set a dedicated random `ENVSYNC_METRICS_TOKEN` on the service to enable a Prometheus-compatible endpoint. Give only the collector the token. Keep the endpoint on a private HTTPS connection when scraping remotely. Existing project reader, writer, and maintainer credentials are separate.

For an OpenTelemetry Collector with the Prometheus receiver, configure a scrape job like this and compose it into your existing metrics pipeline:

```yaml
receivers:
  prometheus:
    config:
      scrape_configs:
        - job_name: envsync
          scheme: https
          metrics_path: /metrics
          authorization:
            type: Bearer
            credentials_file: /run/secrets/envsync-metrics-token
          static_configs:
            - targets: ["envsync.internal.example:443"]
```

The service exports response counts and latency histograms. Labels are limited to fixed route categories, known methods, and status classes. No project IDs, key names, URLs, credentials, or input fingerprints are emitted. Metrics are in memory and reset when the service restarts.

The route categories are `health`, `dashboard`, `scans`, `inventory-snapshots`, `audit-events`, `activity`, `policy`, `deployments`, `variables` and `other`. Accounts mode (`ENVSYNC_ACCOUNTS=true`) adds `auth`, `account`, `sessions`, `organizations` (including an organization's activity record), `members`, `invitations`, `join`, `workspaces`, `directory_projects` and `keys` (personal and service access keys, and the list of a person's service keys) and `find`.

Use your existing collector or monitoring stack to alert on sustained server errors and readiness failures. Scan-level quality and deployment readiness are available in the report data, where project access is enforced.

## Verify the scrape

With metrics enabled, use the same credential in the test runner:

```sh
node scripts/smoke-metrics.mjs http://127.0.0.1:8080
```

The test checks anonymous denial, performs a health request, and reads the corresponding metric. This smoke test supports loopback HTTP for local testing; the collector configuration above uses HTTPS.

Scrape the metadata service from the same trust boundary as the operator. Store the metrics token with your normal secret management workflow.

Check that the collector rejects an invalid bearer token before rolling out a new scrape target.

Track both request errors and readiness. A successful metrics scrape alone does not establish database access.
