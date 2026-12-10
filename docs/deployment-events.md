# Publish deployment events

A trusted deployment job can record its start and outcome in EnvSync. Events carry a version, deployment ID, exact Git revision, application target, outcome, and UTC timestamp. Do not include raw logs or provider secrets.

Use the event helper from a pinned EnvSync checkout or installed package. In the protected deployment job, set these fields using the orchestrator's own metadata:

- `ENVSYNC_TARGET` is the application component and environment, such as `billing/production`.
- `ENVSYNC_DEPLOYMENT_ID` identifies the deployment attempt. Include a run attempt number when a retry creates a distinct deployment.
- `ENVSYNC_REVISION` is the exact deployed Git commit.
- `ENVSYNC_PUBLISH_TOKEN` is the project writer credential for the protected job.

```sh
event_dir="$(mktemp -d)"
event_id="$(node /path/to/envsync/scripts/deployment-event.mjs "$event_dir/started.json" started)"
envsync publish --address https://envsync.example.org --project billing --kind deployment \
  --file "$event_dir/started.json" --id "$event_id"
```

After the deployment finishes, run the same helper with a separate file and `succeeded`, `failed`, or `cancelled`. Publish outcomes even when the deployment command fails. On GitHub Actions, run the outcome recording step with an appropriate always-run condition in the protected job rather than in an untrusted PR job.

Each stage produces a stable idempotency identity. If the publication request needs to be retried, use the original event file and ID so its timestamp remains unchanged. Generate a new attempt ID for an actual redeployment. The service rejects changes to an existing event.

```sh
envsync deployments --address https://envsync.example.org --project billing
```

Readers supply `ENVSYNC_PROJECT_TOKEN`. Results list the latest 100 observations by occurrence time, including delayed events in their original timeline order. A matching deployment ID or revision provides correlation evidence. It does not establish causation.

For a restricted runtime database role, grant `SELECT, INSERT, UPDATE, DELETE` on `envsync_deployments`. Deployed and received timestamps have different roles. The timeline orders by the deployment timestamp and retention uses when EnvSync received the event.

Deployment IDs should be unique within a project for each orchestrator attempt.

A timed-out publication can have reached storage. Replaying the same canonical event with its original ID returns the recorded result.

Do not use incident logs or process command lines as deployment IDs.
