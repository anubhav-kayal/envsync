# Run EnvSync on Kubernetes

The manifests in `deploy/kubernetes` run the optional metadata service. CLI users and repository checks can work without a cluster.

1. Build `deploy/Dockerfile` and push the image to your approved registry. Replace `envsync-image:local` with the same immutable image digest in the migration job and deployment template, or apply the replacement in your deployment pipeline.
2. Provision PostgreSQL and a restricted application login. Create `envsync-runtime` and `envsync-migration` Secrets with distinct `database-url` entries. Create `envsync-projects` with an operator-managed `projects.json` entry. Keep credentials out of Git.
3. Create the restricted login role first, then create the migration Job from `migrate.yaml` and wait for completion. The Job grants that role its access through `ENVSYNC_RUNTIME_ROLE` (`envsync_runtime` in the manifest; edit it if your role is named differently), as described in the [self-hosting guide](self-hosting.md). On every upgrade, rerun the Job and wait for it before rolling out the new Deployment, or the new pods exit at startup. The Deployment enforces row isolation and does not mount the migration credential.
4. Apply the Kustomize resources in your namespace. Expose the internal Service through a trusted HTTPS proxy if users access it remotely. Verify readiness and project-scoped access before adding a route.

Keep one replica when using in-process OIDC sessions. Upgrades restart those sessions. Configure cluster network policies according to the actual PostgreSQL, proxy, and identity-provider endpoints. No service account token is mounted for the application or migration Job.

The application reports liveness from its own process and readiness from PostgreSQL. Neither probe returns a database error or project details.
