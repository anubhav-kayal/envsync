# Kubernetes deployment evidence

Use a Kubernetes target to connect application configuration to a static Deployment manifest.

```json
{
  "component": "billing",
  "environment": "production",
  "root": "services/billing",
  "scope": "billing-production",
  "schema": "schemas/billing.json",
  "kubernetes": {
    "file": "deploy/billing.yaml",
    "workload": "billing",
    "container": "api"
  }
}
```

The file can contain multiple YAML documents. EnvSync selects exactly one named Deployment and one named container. Use a separate target definition for each application component and deployment environment.

The scanner records explicit `env` entries backed by `secretKeyRef` or `configMapKeyRef`. The application variable and referenced resource key may differ. Guard can flag changes to a required key's recorded resource kind, name, or key.

A checked-in reference does not establish presence in a cluster. Readiness remains unknown until a future trusted cluster inventory can attest the resource binding. The scanner does not contact Kubernetes, apply manifests, read Kubernetes Secrets, or evaluate Helm and Kustomize.

The [billing example](../examples/kubernetes/) contains a complete source, contract, and Deployment mapping. Copy it to a scratch Git repository and run `envsync doctor --json` to inspect the reference evidence.
