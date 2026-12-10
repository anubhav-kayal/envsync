# Pilot EnvSync on a repository

Start with a repository where at least two targets use different inventories. The CLI and GitHub or GitLab checks can all run without deploying a dashboard.

1. Verify a CLI archive and run the [sample review](../examples/billing/). The checkout command `npm run demo:cli` exercises both the blocking and recovered outcomes using synthetic metadata.
2. Run `envsync doctor` at the application root. Draft a contract with `envsync init` and review required keys with the application team.
3. Define deployment targets and collect inventories using a scoped read-only provider identity. Compare current output with the checks your team already runs.
4. Enable advisory Guard first. Choose one real pull request that introduces or modifies a configuration dependency and track what evidence appears.
5. If advisory output is accurate, select specific rules for a protected deployment gate. Keep fork jobs free of provider credentials.

## Record outcomes

Collect these observations during onboarding without sharing secret values or private key names:

- Time from installation to a first useful report.
- Number of supported, unresolved, and skipped references.
- Whether a review identified a missing deployment input and the relevant change to make.
- Whether a potential blocking result had enough evidence to justify stopping a deployment.
- Which other providers or syntax patterns represented real blockers.

Compare findings against the team's current workflow, such as Varlock or a runtime schema validator. Keep examples reproducible without accessing production. Record failures and unsupported patterns alongside favorable outcomes.

Use the [roadmap status](roadmap-status.md) to distinguish local implementation from production or provider verification when reporting pilot results.
