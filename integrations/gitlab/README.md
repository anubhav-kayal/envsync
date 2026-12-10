# GitLab merge request checks

Copy the job in [envsync.gitlab-ci.yml](envsync.gitlab-ci.yml) into your project's pipeline configuration. Set these two CI variables:

- `ENVSYNC_REPOSITORY` is the HTTPS URL of the public EnvSync Git repository.
- `ENVSYNC_REVISION` is a reviewed full commit SHA from that repository.

The job checks out EnvSync in a different directory from the application and compares the merge request diff base to the checked-out commit. Repository revisions are analyzed as source data. EnvSync's package installation uses its own lockfile and disables package scripts.

Merge the application's `envsync.json`, contracts, and `envsync.policy.json` before enabling the check. If a custom clone lacks the diff base, configure GitLab to fetch full history as shown in the example. Keep the workflow in a trusted configuration if it is used as an enforced merge check.

## Inventory and fork access

The sample MR job does not request provider credentials or fetch environment inventories. Configure AWS or OpenBao collection in a separate trusted, protected workflow. It can pass the snapshot to Guard with `--inventory FILE` when enforcing deployment readiness. The collector runner must have the intended region or provider address and token scopes.

Treat the GitLab fork pipeline as untrusted. Do not run a fork pipeline in the parent project with sensitive credentials enabled. If the deployment cannot share inventory key names with everyone who can read the MR job, keep the inventory and detailed results in the protected workflow.

## Policy

The base branch owns policy. Default to advisory checks until representative merge requests have been reviewed. Use a protected deployment job to fail on incomplete metadata if validation requires a fresh inventory.
