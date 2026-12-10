# Manage project access with the CLI

The organization and workspace fields in the projects file help operators group existing projects. Project IDs still define authentication and database tenancy.

```sh
envsync access list --projects projects.local.json
envsync access grant --projects projects.local.json --oidc oidc.json \
  --subject idp-subject --project billing --role viewer
envsync access revoke --projects projects.local.json --oidc oidc.json \
  --subject idp-subject --project billing
```

The list includes project IDs and group labels without displaying bearer tokens. Grant accepts `viewer` or `maintainer`. Revocation removes the selected membership. Operators run these commands on their private configuration file, then deploy the updated file through their normal process and restart the service. The restart clears in-process OIDC sessions.

Membership edits validate all existing role assignments. The CLI replaces the OIDC file atomically and takes an exclusive lock to reject simultaneous CLI changes. Use a dedicated operator-owned directory, keep credentials files outside source control, and ensure the service can read the deployed version. On Windows, protect the destination directory with appropriate ACLs.

Organization and workspace labels are descriptive grouping. A user's membership in one project does not grant access to other projects in the same group.

Use the identity provider's immutable subject value. Display names and email addresses are not substitutes unless the issuer explicitly defines them as the subject.

For a revocation drill, remove the membership, redeploy the file, and confirm that both existing and new sessions are denied the affected project.

The access commands do not change provider roles. Apply provider-side access through the provider's own identity and authorization system.
