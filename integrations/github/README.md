# GitHub Actions Guard

Copy [envsync-guard.yml](envsync-guard.yml) into the application repository's `.github/workflows` directory. Both pull request revisions must contain a valid `envsync.json` and its contracts. Merge that initial setup before enabling the check.

Set two repository variables.

- `ENVSYNC_REPOSITORY` is the public EnvSync repository in `owner/repository` form.
- `ENVSYNC_REVISION` is a reviewed full commit SHA from that repository.

Upgrade by reviewing a new commit and changing the SHA. The job analyzes the application checkout and installs dependencies only from EnvSync's locked tool checkout.

## Base branch policy

Add `envsync.policy.json` to the application repository. Start in advisory mode while reviewing findings.

```json
{
  "mode": "advisory",
  "blockingRules": [
    "missing-required",
    "protected-mapping-change",
    "required-key-removed",
    "protected-binding-changed"
  ]
}
```

Guard reads this file from the base commit. Changes to it in the PR take effect on subsequent PRs after merging. Protect workflow and policy edits with branch protection and required review. The template reads no provider credentials and grants only repository-content read access.

## Deployment readiness

The fork-safe example omits deployment inventory. The report can still show code and contract findings, while required-key readiness remains unknown.

For an actual deployment gate, invoke the pinned tool from a separate trusted job and pass a metadata-only inventory with `--inventory FILE`. Pass multiple inventories with repeated flags. The publisher should run outside pull request code and should finish before the gate starts.

Use `"mode": "blocking"` and `"requireFreshInventory": true` to make unknown required-key readiness fail that workflow. Select targets and scopes deliberately because this option applies to the complete comparison. In particular, an unresolved Compose binding can fail the deployment gate even if the application happens to start successfully.

An inventory exposes key names. Keep inventories and detailed job output within their authorized audience. Do not add secrets to a workflow that processes fork PRs. Do not run project scripts as part of the analysis step.

## Exit status

A blocking policy violation returns exit status 1. Invalid input or an unavailable Git revision returns 2. Read the report for evidence and the affected target.
