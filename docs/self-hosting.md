# Self-hosted metadata preview

The service stores scan results and serves a configuration dashboard. It stores names and evidence. If the operator turns on the vault (`ENVSYNC_VAULT=true`, see below), it also stores values that people put there, encrypted with a key kept outside the database; reports, activity, metrics and logs never contain values. Provider credentials and application source remain with the producer.

## Start the preview

1. Create `deploy/projects.local.json` as a JSON array. Each entry has an `id`, a `reader` token, and a different `writer` token. Generate each token with `openssl rand -hex 32`.
2. Set `POSTGRES_PASSWORD` to a random password and set `DATABASE_URL` to the corresponding PostgreSQL connection string using host `db` and database `envsync`. URL-encode the password if necessary.
3. Run `docker compose -f deploy/compose.yaml up --build` and visit `http://127.0.0.1:8080`. The Compose setup binds to loopback. For remote use, configure a trusted HTTPS reverse proxy and keep the backend listener private.
4. Enter the project ID and reader token. Reports appear after a writer publishes one.

The preview supports project-specific bearer tokens and optional OIDC read sessions. Individual audit identity remains limited. For database row isolation, use the restricted runtime role setup below. Operate it inside one trust domain. Use a separate database migration identity for hardened deployments and grant the runtime only the necessary table privileges.

## Publish an observation

Create a report against an immutable commit in the application repository.

```sh
envsync doctor --ref HEAD --inventory inventory.json --json > report.json
envsync publish --address https://envsync.example.org --project billing --file report.json
```

Set the writer token in `ENVSYNC_PUBLISH_TOKEN` using the trusted runner's credential mechanism. The publisher accepts HTTPS, or plain http on a loopback address (`localhost`, `127.0.0.0/8`, `[::1]`) for local development, and refuses redirects. Secret providers still require HTTPS. A failed call says whether the server was unreachable, timed out, rejected the credential, did not know the project, was limiting requests, or failed itself. For idempotent retries supply the same UUID through `--id`. The dashboard token has read permission and cannot submit reports.

The latest 50 reports per project are listed. The service deletes reports older than 30 days via an hourly task that covers every project in the database, including any not listed in the projects file. To back up the metadata store, take an encrypted off-host PostgreSQL backup. Restore into a fresh database and validate project-scoped access before routing traffic to it. Keep credential configuration separately and rotate it when restoring from a suspected compromise.

To view the metadata graph, select a report and click a variable. The view lists observed source and target connections from that report. An absent connection can reflect limited scanner coverage.

## Optional OIDC access

Register a confidential client in your identity provider and allow the exact redirect URI `https://your-envsync-host/auth/callback`. Configure authorization code flow with PKCE, RS256 or ES256 ID tokens, and client secret POST authentication.

Provide an operator-owned JSON file via `ENVSYNC_OIDC_FILE` and supply the client secret through `ENVSYNC_OIDC_SECRET`. When using Compose, mount the file read-only and add these environment settings in an override.

```json
{
  "origin": "https://envsync.example.org",
  "issuer": "https://login.example.org",
  "authorizationEndpoint": "https://login.example.org/authorize",
  "tokenEndpoint": "https://login.example.org/token",
  "jwksUri": "https://login.example.org/jwks",
  "clientId": "envsync",
  "members": {"provider-subject-id": ["billing"]}
}
```

Members are mapped by issuer subject. Sessions last one hour, are revoked at sign-out, and clear on process restart. Configure HTTPS at the proxy so the browser can use secure cookies. OIDC sessions grant access according to explicit project memberships. A separate project writer identity is still required to publish.

## Failed credentials and proxies

Repeated failed project credentials are limited: after 20 failures with the same credential for a project within 15 minutes, further failures for it get `429` with a `Retry-After` header. A valid credential or session is checked first and is never blocked or slowed by these counters. Counters live in PostgreSQL, so a restart does not reset them. Run `migrate` after upgrading; it adds the `envsync_limits` table and grants the runtime role access to it.

Limits by caller address need to know who the caller is. Set `ENVSYNC_TRUSTED_PROXIES` to a comma-separated list of the addresses or CIDR ranges of your reverse proxies (for example `10.0.0.0/8`), or to `none` when clients connect directly. With it set, 60 failures from one address in 15 minutes block that address's failed attempts. The address is the connection peer, unless the peer is a trusted proxy; then `X-Forwarded-For` is read from the right, skipping trusted hops, so a value a client forges is ignored. IPv6 addresses are counted by their /64 prefix. Without the setting there are no address limits, because everyone behind a proxy would otherwise share one address, and failed-credential counters then live in memory only (bounded, and reset on restart) so invented tokens cannot grow the database. The Compose file passes the variable through, and the Kubernetes Deployment carries it with an empty value.

## Accounts mode settings

By default EnvSync behaves as before: project credentials from the projects file, and sign-in sessions held in memory. Setting `ENVSYNC_ACCOUNTS=true` selects accounts mode, which keeps people and sessions in the database. It is off unless the value is exactly `true`; with it off, the settings below are ignored.

| Variable | Needed | Meaning |
|---|---|---|
| `ENVSYNC_ACCOUNTS` | to switch on | `true` or `false` (empty means `false`) |
| `ENVSYNC_ORIGIN` | accounts mode | The address people use, such as `https://envsync.example.org`. Scheme, host and optional port only. It must be `https`, or `http` on `localhost` or a loopback address for development |
| `ENVSYNC_TRUSTED_PROXIES` | accounts mode | As above: a list of proxy addresses or CIDR ranges, or `none`. Accounts mode refuses to start without it, because sign-in limits need the caller's address |
| `ENVSYNC_SIGNUP` | optional | `invite` (default) or `open`; who may create an account |
| `ENVSYNC_PUBLIC_HANDOFF` | optional | `true` lets a handoff be made without an account (ten an hour for one address); off by default. See [handoffs](handoffs.md) |
| `ENVSYNC_LANDING` | optional | `true` (default) or `false`. With `false` a signed-out visitor goes straight to the sign-in instead of the product page, for an install used only inside one team |
| `ENVSYNC_VAULT` | to switch on | `true` or `false` (empty means `false`). Stores values, sealed with the key file. Needs accounts mode, `ENVSYNC_KEYS_FILE` and `ENVSYNC_REQUIRE_RLS=true`, and refuses to start without them or when the database role can bypass row-level security. Run `migrate` with it set too. `deploy/compose.vault.yaml` is the Compose overlay |
| `ENVSYNC_KEYS_FILE` | optional | Path to the key file, `{"active": "k1", "keys": {"k1": "<32 random bytes in base64>"}}`. It seals authenticator secrets; without it accounts mode starts with authenticator setup off |

In accounts mode the projects file is optional. A missing or invalid setting stops startup with a message naming it.

The key file holds named keys, each 32 random bytes in base64 (`openssl rand -base64 32`), and names the one to seal with. Keep it apart from database backups: it is the only way to open what it sealed. Migration 14 records, for each key, a known text sealed with it (`envsync_key_checks`). Startup stops, naming the problem, when the file cannot be read, when a key recorded in the database is missing from the file or is a different key of the same name, and when sealed secrets exist but no file is set. A server with no key file and nothing sealed starts normally. If the file was lost before anyone enrolled, so nothing is sealed, delete the rows of `envsync_key_checks` as the owner role and start again with the new file. To add a key, put it in the file and make it active; keep the old key in the file for as long as anything is sealed with it.

Second factors (migrations 15 to 17). A person's authenticator secret is stored only sealed with the key file, bound to that person, and each code works once: the newest accepted 30-second step is recorded in the same statement that checks it, so parallel requests with one code cannot both pass. Recovery codes are eight per person, kept as digests and spent once. A person with a second factor who passes the password or the provider gets only a half-signed-in cookie (`__Host-envsync-second`, ten minutes, a challenge row and not a session), and `POST /auth/second` is the one route that accepts it. Each attempt is counted before its code is checked, so parallel guesses are limited as well: the fifth attempt in a wait ends it, and the password must be entered again, and twenty attempts in 15 minutes block the person's second step. A right code gives its attempt back. These limits live in PostgreSQL. Codes and secrets are never logged and never appear in activity or metrics. Without a key file nobody can enrol an authenticator, so only people with a passkey are asked for a second step.

Setting up and checking a second factor happens on the account page. Setup needs a sign-in within ten minutes and shows a QR code and the same key as text, once; nothing is on until the first code from the app is confirmed, and the eight recovery codes appear only then. Verify (`POST /v1/me/verify`) checks a code or recovery code again on one session and unlocks protected actions on that session for ten minutes: making a key that can read values, removing the authenticator or renewing its codes, deleting an organization or a project, and transferring ownership. A person with a second factor must pass Verify for these, and a recent sign-in no longer suffices; a person without one keeps the recent-sign-in rule. Signing in with the second step counts as a check. Wrong Verify codes are counted before they are checked: the fifth attempt locks that session for 15 minutes and the twentieth locks the person's checks, counted in PostgreSQL. Adding an authenticator or a passkey is a protected action too, and a second factor added later leaves the saved recovery codes as they are.

Migration 6 creates the tables for people and sign-in sessions (`envsync_users`, `envsync_identities`, `envsync_credentials`, `envsync_sessions`, `envsync_challenges`), each with row policies keyed by what the request proves: the person, the sign-in address, the OIDC identity, or the digest of a cookie or one-time code. Cookies and codes are stored only as SHA-256 digests. Sessions end after 7 days whatever their activity, and the hourly cleanup removes expired sessions and codes. Only accounts mode needs these tables: with `ENVSYNC_ACCOUNTS` off, startup neither checks their grants nor waits for the migration. To run accounts mode under a restricted role, run `migrate` with `ENVSYNC_ACCOUNTS=true` and `ENVSYNC_RUNTIME_ROLE` as well; otherwise the role is not granted access to them and startup prints the missing grants. The Compose and Kubernetes migrate jobs carry the variable.

Migration 8 creates the directory: organizations, their members, workspaces, projects and who may open a restricted project (`envsync_organizations`, `envsync_members`, `envsync_workspaces`, `envsync_workspace_members`, `envsync_projects`, `envsync_project_people`, `envsync_seeded_projects`). It is also accounts mode only, and an organization has at most one owner. When the server starts in accounts mode with a projects file, each project in it is copied into the directory once, without its credentials, under the organization and workspace the file names (default for either when absent). The copy is recorded, so a project that is later deleted or moved is never restored or moved back by a restart. A project id in the file that already belongs to a project made in the dashboard stops startup with a message naming it.

In accounts mode a signed-in person may use the project routes too, with the role the directory gives them: owner and administrator of the organization (both see every project, restricted or not), or the workspace role of a member (maintainer, consumer or viewer; a restricted project also needs them listed for it). Viewers and above read reports and policy; maintainers and above also edit policy and read project activity; stored values are read and saved only with the vault on, as below. A project the person cannot see answers 404 with the same body as a project that does not exist, and one they can see but may not change answers 403. File credentials and `oidc.json` members keep their meaning and still answer 401 for every failure; a browser still cannot publish reports, and a change made with a cookie needs the exact origin, as elsewhere.

Migration 9 lets the people of one organization read each other's names, lets organization events (no project) enter the activity log, and lets a setup code look up an organization by its address. In accounts mode a signed-in person may create an organization (up to 20 owned), and administrators rename it; only the owner changes its address, hands ownership to a member (within 10 minutes of signing in) or removes administrators. The owner cannot leave without transferring first, so an organization always has an owner. See `docs/openapi.yaml` for the routes.

Migration 10 lets a workspace be found by its id alone, so a route that names only a workspace can find its organization before deciding what the caller may see. Owners and administrators make workspaces, list ordinary members in them (as maintainer, consumer or viewer) and delete them; maintainers of a workspace, administrators and the owner make and edit projects there, whose ids are made from the name and are never one the projects file used. Administrators and the owner delete projects, restrict a project to the people listed for it, and move it to another workspace of the same organization (listed people who are also in the new workspace stay listed). Deleting a project removes its scans, inventories, deployments and policy in one transaction and makes its file credentials answer 401 from then on; deleting a workspace deletes its projects, and the owner, within 10 minutes of signing in, may delete the organization. The activity record of each deletion stays. Accounts mode now also needs `DELETE` on `envsync_policies`: a restricted-role install runs `migrate` again with `ENVSYNC_RUNTIME_ROLE` and `ENVSYNC_ACCOUNTS=true`, or applies the grant the server prints at startup.

Migration 11 adds invitations (`envsync_invitations`). Owners and administrators make them (only the owner may invite administrators) with `POST /v1/organizations/{id}/invitations`: a role, optionally one workspace with a workspace role for an ordinary member, up to 100 uses and up to 720 hours (defaults: one use, seven days). The answer holds the code once, as `join-` and four groups of four characters, with a link that carries it in the fragment (`/#/join/<code>`); only a digest is stored, so a lost code cannot be recovered, only replaced. They can be listed and revoked; an organization may have 100 open at a time. `POST /v1/invitations/preview` shows what a code offers without an account. A signed-in person joins with `POST /v1/invitations/accept`, a new person with `invitation` on `POST /auth/register` (the account and the membership are made together, or neither is), and a provider sign-in with `POST /auth/oidc/start`, which also makes an account for an unknown identity when sign-up is by invitation only. A person who is a member already keeps their role and uses nothing up. An invitation stops working the moment the person who made it no longer may (they left, were demoted, or for an administrator invitation are no longer the owner). Uses are counted under a row lock, so parallel accepts never exceed the limit. Every code that cannot be used answers the same, and wrong ones are counted per person and, where trusted proxies are set, per address.

Migration 20 adds the vault's tables (`envsync_environments`, `envsync_environment_targets`, `envsync_values`), each row naming its project and opened only by that project's scope. It is applied by every `migrate` run, but only a server started with `ENVSYNC_VAULT=true` waits for it and needs its grants; run `migrate` with `ENVSYNC_VAULT=true` and `ENVSYNC_RUNTIME_ROLE` to grant them. A stored value is sealed and never readable in the database, but its existence makes the key file mandatory at startup, even if the vault is switched off again. Deleting a project deletes its environments and values.

With the vault on, a project has up to 20 environments (`GET` and `POST /v1/projects/{id}/environments`, and `GET`, `PATCH` and `DELETE` on `.../environments/{slug}`). Each has a name, an address made from it, and the targets (`component/environment`, as in the policy) it covers; a target belongs to at most one environment. Maintainers, administrators and the owner, signed in, make and change them; everyone who sees the project lists them, names only. File credentials can list names as a reader and can never change an environment. Making, renaming and deleting are recorded in the project's activity and in its organization's.

Values (vault on). Each is sealed with AES-256-GCM under a subkey the key file derives for its project, and bound to its project, environment and name, so a ciphertext copied to another row does not open there; renaming a variable opens and seals it again on the server without sending it. A save (`PATCH .../environments/{slug}/values` with `If-Match` set to the revision) takes `set`, `rename` and `remove`, writes nothing if the revision is stale, and holds at most 1,000 variables and 4 MiB of names and values per environment, counted under a lock. Reading (`GET` on the same path) returns JSON or `?format=dotenv`, or only the names with `?format=names`. Maintainers, consumers and administrators read, and so do access keys with `values:read` (viewers, file credentials and `oidc.json` members never do); a person needs a second factor and a Verify within ten minutes on that session. Each read is recorded before it is sent, and a save records the names set, never the values. Reports, activity, metrics, logs and error answers never contain a value.

Names as an inventory and in the dashboard (vault on). `GET .../environments/{slug}/inventory` serves the environment's live names as an inventory snapshot (`scope` from `?scope=`, defaulting to the environment's address; complete; no value), so `doctor`, `guard` and `drift` can read it without values. It needs only the right to read names, and a name with a dot or hyphen is stored but left out, because no contract can name it. The variables view and Find also read the names a vault environment holds: the vault decides the column of each target it lists, a check it covers is present or missing from what the vault holds now (the scan stays as a second source, and a difference is shown), and a name only the vault holds is a row that nothing tracks.

**Backup, key loss, rotation and restore.** See [Vault: key file, backup, key loss and restore](vault-backup.md). In short: back up the database and the key file separately, because the dump alone opens nothing; a lost key file loses the values sealed with it, with no recovery; `node src/server/main.mjs rekey` (with `ADMIN_DATABASE_URL` and `ENVSYNC_KEYS_FILE`) seals everything again with the active key and can be stopped and run again; and `scripts/smoke-vault.mjs` checks a running vault.

Migration 13 adds access keys (`envsync_tokens`): personal keys for a person and service keys for a project, stored only as SHA-256 digests, with permissions, an expiry of up to a year, the time of last use, and row policies that open a key by its digest, by its owner, or by its organization. The runtime role needs `SELECT, INSERT, UPDATE` on it (a restricted-role install runs `migrate` again with `ENVSYNC_RUNTIME_ROLE` and `ENVSYNC_ACCOUNTS=true`, or applies the grant the server prints at startup). Keys are never deleted by the server; deleting a project or a person removes theirs. See [Access keys](access-keys.md) for what a key may do, the limits, and moving a project off the projects file's tokens.

`GET /auth/login?return=%23%2Fprojects%2Fbilling` (or `returnTo` on `POST /auth/oidc/start`) brings a provider sign-in back to that dashboard page. Only a fragment of letters, digits, dot, hyphen, underscore and slash is accepted, up to 200 characters; anything else is ignored. It stays on the server with the flow and is never sent to the provider. Existing installs need `migrate` with `ENVSYNC_ACCOUNTS=true` to apply migration 11; the runtime role gets `SELECT, INSERT, UPDATE` on `envsync_invitations`.

### Password storage

Passwords are stored as scrypt hashes (N=2^15, r=8, p=3, a random 16-byte salt) and compared in constant time. Each hash may use up to 64 MiB, so at most two run at once and four more may wait; a further check is refused at once instead of queuing memory without bound (the sign-in routes answer that with `429` and a `Retry-After` of two seconds). A sign-in for an unknown address does the same work as one for a known address. New passwords must be 12 characters to 256 bytes long.

### Password sign-in, codes and limits

In accounts mode people sign in with an email address and password at `POST /auth/password`, sign out at `POST /auth/logout`, and the server keeps their sessions in the database. The cookie is a random 256-bit secret named `__Host-envsync`; only its SHA-256 is stored. A session ends after 12 hours without use and after 7 days whatever its use. Every change made with the cookie must carry an `Origin` header equal to `ENVSYNC_ORIGIN` exactly, and JSON routes must send `Content-Type: application/json`; anything else is refused with `403` or `415`.

There is no emailed reset. An operator issues one-time codes with the owner database role (`ADMIN_DATABASE_URL`), after running `migrate` with `ENVSYNC_ACCOUNTS=true`:

```sh
node src/server/main.mjs setup "Acme"      # a code for the first owner, valid 24 hours; names are optional
node src/server/main.mjs recover ann@example.org   # a code to set a new password, valid one hour
node src/server/main.mjs reset-factors ann@example.org   # removes every second factor, recovery code and session of that account
```

`reset-factors` is for a person who has lost their second factors and belongs to more than one organization, whom no single owner may reset. The owner of an organization can reset a member who belongs only to that organization from the People page. Either way the person signs in with their password alone and sets up again, and the reset is written to their own security record.

A setup code lets one person register at `POST /auth/register` when `ENVSYNC_SIGNUP` is `invite`; with `open`, anyone may register without a code. A recovery code is spent at `POST /auth/recover` with a new password and ends all of that person's sessions. Codes are four groups of four characters, are stored only as digests, and work once. Organizations named in a setup code are claimed by whoever spends it, in the same step: each one that has no owner gets this person as owner (one that does is left alone, and one that does not exist is created), and the claim is recorded in the organization's activity.

Failed sign-ins are counted in PostgreSQL, so they survive a restart: ten wrong passwords for one account from one address block that pair for 15 minutes, 60 failures from one address block it, and once an account has seen five wrong passwords from anywhere in 15 minutes, each further wrong password waits two seconds before it is answered. No account-wide rule ever refuses the right password, so a stranger who keeps guessing cannot lock the owner out; the right password is never delayed. A correct sign-in clears only its own pair. Creating accounts and guessing codes are limited per address too. All of this uses the address found through `ENVSYNC_TRUSTED_PROXIES`.

With accounts mode on, the OIDC sign-in asks for `openid email profile`, `members` in the OIDC file may be left out, and an entry for a project this server does not know grants nothing and is reported at startup. The `origin` in the OIDC file must be the same as `ENVSYNC_ORIGIN`, or startup stops.

Signing in through OIDC now makes an account. A known identity (issuer and subject) signs in to its person and starts a database session. An unknown one creates a person when `ENVSYNC_SIGNUP=open`, or when the operator has listed that subject in `members`; with `ENVSYNC_SIGNUP=invite` anyone else is sent back to the sign-in page (invitations arrive with organizations). The provider's `email_verified` must be the JSON value `true` for the address to count as verified.

A matching email never links an identity by itself. When a verified address is already held by another person, or is another person's password sign-in address, nothing is created or linked: the browser lands on `/?sign-in=choose` with a ten-minute choice. The person can prove they own the existing account by entering its address and password (`POST /auth/oidc/link`), which adds the identity to it, or continue as a separate account (`POST /auth/oidc/continue`). A separate account keeps the address verified unless another person already holds it verified, because only one person can; an unverified password registration never blocks it. A signed-in person can also add a sign-in with `POST /v1/me/identities/link`, which returns the provider address to send the browser to. The project access `members` grants follows the person's live database session: it works for every sign-in method of a person who has linked a listed identity, and it ends at once when the session ends or expires, or when the identity is removed.

## Your own account (accounts mode)

`GET /v1/me` shows the person (name, addresses, whether there is a password, linked identities without their provider subject). `PATCH /v1/me` changes the name. `PUT /v1/me/password` takes `current` and `password`, ends every other session and keeps this one. `GET /v1/me/sessions` lists live sessions with the current one marked, `DELETE /v1/me/sessions/{id}` ends one and `DELETE /v1/me/sessions` ends all the others. `DELETE /v1/me/identities/{id}` removes a linked sign-in, but never the last way to sign in. All of these need the session cookie, and every change needs the exact `Origin` and a JSON content type.

Changing a password and adding or removing a linked sign-in need a sign-in within the last 10 minutes; otherwise the answer is 403 with code `recent_signin`. Signing in again satisfies it, and so does `POST /v1/me/reauth` with the password, which keeps the session. For a person who signs in only through a provider this is only as strong as the provider's own session, which may let them straight back in. Wrong current passwords are counted per person, from each place and from anywhere, and then block for a short time. A person with only a provider sign-in adds a first password with `POST /v1/me/password` (`password` only). It needs the same recent sign-in. The sign-in address is the person's own verified email; an unverified or missing email answers 409 `no_verified_email`, an account that has a password answers 409 `has_password`, and an address that is already another person's password sign-in address answers 409 `address_unavailable` without saying whose it is. Other sessions end, as with a change.

### Compose with accounts mode

`deploy/compose.accounts.yaml` is an overlay that turns accounts mode on and runs the server as a restricted database role:

```sh
POSTGRES_PASSWORD=... ENVSYNC_RUNTIME_PASSWORD=... DATABASE_URL=unused \
ENVSYNC_ORIGIN=http://localhost:8080 ENVSYNC_TRUSTED_PROXIES=none \
docker compose -f deploy/compose.yaml -f deploy/compose.accounts.yaml up --build
```

A one-shot `role` service creates (or resets the password of) the login role `envsync_runtime`, which is not a superuser, owns nothing and cannot bypass row policies. `migrate` runs as the database owner and grants that role exactly what the server uses, including the people and session tables. The server gets only the restricted role's address and starts with `ENVSYNC_REQUIRE_RLS=true`. The projects file is not mounted in this setup. Use letters and digits in the two passwords, because they are placed in connection addresses. The base file still insists on `DATABASE_URL`, so give it any value; the overlay replaces it. For anything beyond a local preview put an HTTPS proxy in front, set `ENVSYNC_ORIGIN` to its address and `ENVSYNC_TRUSTED_PROXIES` to its addresses.

## Verify a deployment

For a disposable project with a reader and writer configuration, run the live smoke test from a trusted machine.

```sh
node scripts/smoke.mjs http://127.0.0.1:8080 deploy/projects.local.json
```

The script publishes a synthetic scan to the first configured project. If a second project is present, it also tests that its reader cannot access the first project's data. A retry with the same ID and report succeeds without a duplicate event. A retry with changed content fails.

The smoke test checks dashboard assets, reader and writer permissions, redaction, persistence, and graph retrieval. It leaves its synthetic scan in the selected project, which is why a disposable project is recommended.

## Publication history

The dashboard shows scan publication events. API clients can read the latest 50 events at `GET /v1/projects/{id}/audit-events` with the project's reader authorization.

Every publication (scan, inventory snapshot or deployment) is also recorded in the activity log (`envsync_activity`, added by migration 3) in the same database statement as the report. An activity row holds the credential kind and role (the project writer credential, never the token), the subject, the time, and the client address when `ENVSYNC_TRUSTED_PROXIES` is configured. Project policy edits (`PATCH .../policy`) are recorded the same way as `policy.updated`, naming the maintainer credential or the signed-in OIDC subject, the keys changed and the version change, and are committed with the new policy version. A retried publication adds no second row. The runtime role can add and read activity but not change it, and rows are deleted only after the retention period in the owner-written `envsync_settings` table (`activity_retention_days`, 365 by default; change it with `UPDATE envsync_settings SET value = '730' WHERE key = 'activity_retention_days'` as the database owner). The hourly cleanup applies it, and database policies (migration 4) define the cutoffs. Under a restricted runtime role those policies stop the server deleting activity newer than the retention period; reports, snapshots and deployments are still deletable by the runtime role within a project, and a server running as the table owner is not bound by the policies. Run `migrate` after upgrading.

Read the log at `GET /v1/projects/{id}/activity` with the project maintainer credential or a maintainer OIDC session. It returns up to 100 entries per page, newest first, with `next` as the cursor for the following page. Filters are `action`, `actor` (`file_credential` or `oidc`), `since`, `until` and `limit`; see the [OpenAPI interface](openapi.yaml). Reader and writer credentials cannot read it.

A publication and its audit event are stored in the same database statement. Events contain the scan ID and publication timestamp. The shared writer token identifies the project-scoped capability rather than a person. These events describe report publication only. Check the provider's audit trail for secret lifecycle events.

## Restrict the database runtime role

The default Compose instructions are intended for a local preview. For an isolated database deployment, provision a dedicated login role, for example `envsync_runtime`, with no ownership or membership in the migration role and with neither superuser nor BYPASSRLS privileges. Manage its password outside source control.

Run the migration as the table owner with `ENVSYNC_RUNTIME_ROLE=envsync_runtime`. After applying any missing migrations it grants that role exactly the access the server uses, and it can be rerun safely:

```sh
ADMIN_DATABASE_URL=... ENVSYNC_RUNTIME_ROLE=envsync_runtime node src/server/main.mjs migrate
```

The Compose `migrate` service reads `ENVSYNC_RUNTIME_ROLE`, and the Kubernetes migration job sets it to `envsync_runtime`. Edit the job if your role has another name.

At startup the server checks its tables, grants and migration state. If something is missing it prints the exact `GRANT` statements or the `migrate` command to run, then exits.

**Upgrading a restricted-role install:** always run `migrate` with `ENVSYNC_RUNTIME_ROLE` set before starting the new version. Applying printed grants alone cannot work, because the `envsync_migrations` table does not exist until `migrate` creates it, and the runtime role then needs `SELECT` on it. `migrate` needs only `ADMIN_DATABASE_URL` (or `DATABASE_URL`); it does not read the projects file. The role must already exist, and any role name is accepted.

## Deleted projects and file credentials

When an organization deletes a project in accounts mode, EnvSync keeps a record of the project's id. At startup, a project in the projects file whose id has such a record is left out: its reader and writer credentials are refused, and EnvSync prints a warning that names the project so you can remove it from the file. If the database role EnvSync runs as cannot read these records (an install upgraded without running migrate again with `ENVSYNC_RUNTIME_ROLE`), EnvSync prints `EnvSync warning: cannot read deleted-project records` and cannot refuse them. Run migrate with `ENVSYNC_RUNTIME_ROLE` to fix it.

## Migrations

`migrate` applies numbered, additive steps in order. Each runs in its own transaction while holding a database lock, so several `migrate` runs at once apply each step only once. The first step is the schema earlier versions created, so existing databases adopt it without losing data.

Set `ADMIN_DATABASE_URL` for migrations and use the restricted role for `DATABASE_URL`. Set `ENVSYNC_REQUIRE_RLS=true` on the application to reject a startup configuration that bypasses database row policies. The application container does not receive the admin connection string.

The application binds project scope for each database transaction. Policies then restrict records to that project, in addition to the authorization and query filters already applied by the API. Keep the migration role out of the application environment. Run the live test with at least two projects to verify credential separation. Database scope is defense in depth for application queries. A compromised runtime with direct database access can set its own project context.

Run `node scripts/check-isolation.mjs` with the restricted role's `DATABASE_URL` to test policies independently of API authorization. The script uses synthetic project identifiers and rolls back its database changes.

## Shared project policy

Add an optional, distinct `maintainer` token to the project's credential configuration. A reader can inspect the saved policy. Only a maintainer token can edit it. Keep the maintainer credential separate from scan publishers.

```sh
envsync policy --address https://envsync.example.org --project billing
envsync policy --address https://envsync.example.org --project billing --patch policy-edit.json --if-version 0
```

Provide the project token through `ENVSYNC_PROJECT_TOKEN`. A policy patch accepts an enforcement mode, blocking rules, and the fresh-inventory setting. A stale update is rejected. Re-read the current version before applying edits.

The `migrate` grants already cover the policy table for a restricted role. It uses the same project-scoped row isolation as reports.

A shared policy is a draft for review and distribution. Pull request Guard still reads its enforcement policy from the protected base commit. After review, commit the chosen shared policy fields to that branch.

## Share metadata inventories

```sh
envsync inventory --config collector.json > inventory.json
envsync publish --address https://envsync.example.org --project billing --kind inventory --file inventory.json
```

Project readers can list observations at `GET /v1/projects/{id}/inventory-snapshots` and retrieve an individual observation from `/inventory-snapshots/{snapshotId}`. Only allowlisted metadata is stored. Snapshots and scan reports have separate histories and permissions remain scoped to the project.

### Variables across environments, and Find

`GET /v1/projects/{id}/variables` lists the variable names a project uses against its environments. It works in every mode with a reader file credential, an access key with `reports:read`, or a signed-in person, and it never returns a value. It reads the newest scan report and the newest inventory of each scope.

- A column is an environment: the half of a target after the slash. Two components in one environment share a column, and a cell says how many of its targets are `Present`, `Missing` or `Unknown`, for example `Missing in 1 of 2`. A name that is missing anywhere is missing; otherwise one that is unknown anywhere is unknown.
- Evidence older than 24 hours is unknown, never present. A cell that is unknown says why.
- A Compose service that reads a name under another name is checked under the name it reads, and the cell says so.
- When the scan and a newer inventory disagree, the newer one decides and the cell lists both sources.
- Filters: `state` (`present`, `missing`, `unknown` or `untracked`), `differs=true`, `attention=true` and `name` (part of a name, any case).

Reports published by an older EnvSync CLI carry no scopes, reasons or observation times, so every cell they make is shown as `Unknown: published by an older EnvSync CLI`. Publish again from the upgraded CLI with a new `--id`: a retry of the old id with the new content answers 409, because a report is never changed after it is stored.

In accounts mode `GET /v1/find?q=` searches names across every project the signed-in person can open, and reads no other project. It is limited to 120 searches a minute per person, and lists at most 50 projects of at most 20 names each.


The migration enables project row policies, and the service retains snapshots for 90 days.

List and download snapshots with a project reader token provided through `ENVSYNC_PROJECT_TOKEN`:

```sh
envsync snapshots --address https://envsync.example.org --project billing
envsync snapshots --address https://envsync.example.org --project billing --id SNAPSHOT_UUID > production.json
envsync diff --from staging.json --to production.json
```

Downloading an observation does not refresh it. Doctor and Guard continue to use the original collection timestamp.

See the [OpenAPI interface](openapi.yaml) for project report, inventory, audit, and policy endpoints.

## OIDC project access

Each identity-provider subject can have a list of project IDs or explicit role assignments. The string format continues to mean viewer.

```json
{
  "members": {
    "reviewer-subject": ["billing"],
    "release-engineer-subject": [{"project": "billing", "role": "maintainer"}]
  }
}
```

The signed-in dashboard lists the projects the session can access. Project maintainers can update shared policy through the API from the configured origin. For browser sessions, updates require that origin and a valid version precondition. Project membership mappings are operator-managed and require reload or restart after configuration changes. Write an incident procedure for removing access and rotating operator credentials.
