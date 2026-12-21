# Access keys

Access keys let scripts and pipelines use EnvSync without borrowing a person's sign-in or a token from the projects file. They need accounts mode (`ENVSYNC_ACCOUNTS=true`) and migration 13.

A key looks like `esk1_` followed by 43 characters. It goes wherever the command line accepts a project token, so `ENVSYNC_PUBLISH_TOKEN` and `ENVSYNC_PROJECT_TOKEN` take a key unchanged. EnvSync shows a key once, when it is made, and keeps only its SHA-256 digest: nobody, including an operator reading the database, can recover it. Lose it and make another.

## Two kinds

| | Personal key | Service key |
|---|---|---|
| Belongs to | a person | one project |
| Made on | the account page (`#/account`), or `POST /v1/me/keys` | the project's access page, or `POST /v1/projects/{id}/keys` |
| Reaches | every project its owner reaches now | its own project only |
| Limit | never more than its owner's role allows today | never more than a maintainer could do |
| Made by | the person, for themselves | maintainers, administrators and the owner |
| When its maker leaves | stops with its owner's access | keeps working |

A personal key is read against its owner's current role on every request. Demote its owner to viewer and the key can no longer edit policy; remove them from the project and the key gets the same 404 a missing project gets. A service key is not a person, so it survives people leaving. Removing a person lists the service keys they made and offers to revoke them in the same step (`DELETE /v1/organizations/{id}/members/{user}?revokeKeys=true`).

## Permissions

Each key carries the permissions its maker chose. A key can never do more than its permissions open, and also never more than the limit in the table above.

| Permission | Opens |
|---|---|
| `reports:read` | reports, readiness, variable names, policy |
| `reports:write` | publishing scans, inventories and deployment events |
| `policy:write` | reading and editing policy, and the project's activity |
| `values:read` | with the vault on: read the stored values of an environment (`GET .../environments/{slug}/values`), if the key's owner is a consumer or above on the project. No Verify is asked of a key |
| `values:write` | with the vault on: save values (`PATCH .../environments/{slug}/values`), if the key's owner is a maintainer or above. Without the vault these two open nothing |

A key that lacks a permission, or whose owner lacks the role, gets 403 on a project it can see and 404 on one it cannot. A key that is unknown, revoked or expired gets 401 like any wrong credential, and counts toward the failed-credential limit.

## Lifetime and limits

- An expiry is any date up to a year ahead, or none. A date alone means the end of that day, UTC.
- A person may have 25 live keys, and a project 25 live service keys. Revoked and expired keys do not count.
- Making keys is limited to 10 an hour per person. Making organizations (5 an hour), workspaces, projects and invitations (30 an hour each) is limited per person too. Over the limit the answer is 429 with `Retry-After`.
- Making a key needs a sign-in within the last 10 minutes.
- Revoking is immediate: the key fails on its next request. The list shows the time a key was last used, noted at most once a minute.
- Making and revoking a service key is recorded in the project's activity, with the key's name and id, never the key. Publications and policy edits made with a key are recorded under the key's name.

## Moving a project off the projects file's tokens

Tokens in `projects.local.json` keep working after an upgrade. When a project's pipelines use keys instead, turn the file's tokens off for that project, on its access page or with `PUT /v1/projects/{id}/file-credentials {"accept": false}` (administrators and the owner).

1. Make a service key with the permissions the pipeline needs: `reports:write` for the job that was using the writer token, `reports:read` for readers, `policy:write` for the maintainer token.
2. Put the key where the token was and run the pipeline once.
3. Remove that project's tokens from the projects file and redeploy it.
4. Turn the file's credentials off for the project.

Off, the file's tokens are refused for that project as if they were wrong, and no other project changes. Turn them back on from the same page if something was missed. An EnvSync image older than this release ignores the switch, which is why step 3 comes first.
