# Roadmap status

EnvSync is a CLI-first configuration review tool. The optional PostgreSQL service stores and shares metadata reports. Provider credentials and secret values stay outside that reporting service.

| Milestone | Implemented and verified locally | Remaining evidence or work |
| --- | --- | --- |
| Product validation | Repeatable CLI review demo, comparison-based pilot guide | External teams, measured onboarding, comparative results, retention |
| Local CLI and scanner | Installable archive, supported JS, TS, Python, Go, Java, Spring, Prisma and workflow syntax | Additional framework patterns, benchmark corpus, hosted cross-platform results |
| Doctor and contracts | Schema drafts, redacted local validation, target readiness, contract change review | Wider schema compatibility and automatic inference from runtime schemas |
| Trace, Graph and Impact | File references, deployment bindings, typed CLI graph, dashboard evidence | Function/module reachability analysis and richer interactive graph traversal |
| Guard | Base/head comparison, base policy protections, GitHub and GitLab templates, optional leak evidence | Real hosted checks, branch protection and deployment policy pilots |
| Secrets and provider lifecycle | Metadata inventory and history, CAS rollback for KV v2, AWS rotation request, validated runtime injection | Live AWS, Azure, Google Cloud and Vault tests, additional provider-native workflows |
| Drift and history | Scoped inventories, expiring drift approvals, contract diffs, deployment event correlation and shared ingestion from protected jobs | Live hosted deployment checks and continuous provider-event ingestion |
| Shared dashboard | Project-scoped reports, snapshots, policies, OIDC project roles, CLI membership grants and revocations, organization/workspace labels, restricted PostgreSQL role | Dynamic membership administration and fuller audit activity |
| Diagnosis and production readiness | Deterministic redacted recipes, live restore drill, deployment templates, build provenance workflow | Broader diagnostic recipes, running Kubernetes and IdP checks, independent review |
| Accounts, vault and sharing | Organizations, workspaces and projects with five roles, invitations, second factors and passkeys, access keys, the stored-values vault with `pull`, `push`, `run --pull` and `search`, handoffs (temporary sealed links), full activity record, rate limits, an API description checked against the served routes, and an upgrade from main rehearsed with a way back | Live multi-instance and load evidence, independent review of the sealing and row isolation, a browser pass at 375 pixels with a screen reader on the new screens |
| Distribution | CLI tarball, checksum, clean-install test, SBOM, attestation workflow | Trusted hosted provenance run, public release, registry ownership, maintainer-approved licensing |

## Verification boundaries

The local OrbStack environment is synthetic. A successful fixture demonstrates supported command behavior and permissions in that environment. A cloud CLI test double verifies request construction and response interpretation. It cannot verify a live account's Identity and Access Management policy or service behavior.

A published package requires a reviewable GitHub repository, maintainer-controlled credentials, and a release decision. An independent security review requires a reviewer outside the implementation team. External pilots require participants from the intended audience. Those outcomes cannot be replaced by adding fixtures.

## Keep the CLI first

Run a representative fixture with each important feature before adding a dashboard dependency. Store source-independent metadata only. External integrations should preserve the local report format and retain a useful unknown state if a provider cannot supply evidence.

## Select the next pilot work

- Put one reviewed, immutable CLI archive into a GitHub or GitLab sandbox repository.
- Deploy this project's protected check using only the snapshots authorized for that audience.
- Run one observed configuration change that passes and one that fails, then record why.
- Repeat against a live provider not already tested in OrbStack.
- Ask an independent reviewer to exercise snapshot authorization, scanner containment, release integrity, operator workflows, and recovery.

Update this table as evidence arrives. Record the source revision, provider configuration class, and exact test used for each claim. Keep the team's private configuration names and credentials out of the tracker.

## Useful entry points

- [Local installation and commands](../README.md)
- [Pilot instructions](pilot.md)
- [Scanner coverage](scanners.md)
- [Release workflow](releasing.md)
- [Self-hosting](self-hosting.md)
- [Access keys](access-keys.md)
- [The vault from the command line](vault-cli.md)
- [Handoffs](handoffs.md)
- [Recovery procedure](recovery.md)

A readiness report gives evidence for one input and target at a point in time. Deployment behavior requires separate verification.
