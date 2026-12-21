# Vault: key file, backup, key loss and restore

With the vault on (`ENVSYNC_VAULT=true`) EnvSync stores values. Each is sealed with AES-256-GCM under a subkey that the key file derives for its project, and the database holds only the sealed text. That separation is the whole promise, so it decides how you back up.

## The key file

```json
{"active": "k2", "keys": {"k1": "<32 random bytes in base64>", "k2": "<32 random bytes in base64>"}}
```

Make each key with `openssl rand -base64 32`. Keep the file readable only by the user the server runs as, outside the repository and outside the database backup. The server reads it when it starts, and checks it against `envsync_key_checks`: a file with a missing or different key stops startup with a message that names the key and never repeats it.

## Back up the database and the key file separately

- Back up the database as in [Back up and restore the metadata database](recovery.md). The dump holds sealed values and no key, so by itself it opens nothing.
- Back up the key file to a different place, with different access, such as a password manager or a sealed envelope with the people who may restore. If the dump and the key file are stored together, the separation is gone and anyone who gets the backup gets every value.
- Back up the key file again each time you add a key. A copy that lacks the newest key cannot open values sealed with it.
- Treat every copy of the key file as production secrets.

## If the key file is lost

Nothing can open the values sealed with the lost key, not EnvSync, not the operator, not a database administrator. There is no recovery code, no back door and no way around it.

1. Look for any copy of the file: the backup above, the host, a secrets manager, a Compose secret.
2. If a copy exists with the key that sealed the data, put it back and restart. Startup checks it against `envsync_key_checks`.
3. If none exists, the stored values are gone. Names, environments, reports, people and activity are not affected. Make a new key file, remove the old `envsync_key_checks` rows and the unreadable rows of `envsync_values` with the owner role, start the server, and have people save their values again from their own sources.

Authenticator secrets are sealed with the same file, so people lose their authenticator app too. They sign in with a recovery code or a passkey, or an owner or operator resets their factors (`reset-factors`), and they set up again.

## Rotate the key

1. Add a new key to the file and make it `active`, keeping every old key in the file. Restart the server, so new saves use it.
2. Run `rekey` with the owner database role and the same file. It seals every stored value and authenticator secret again with the active key, in batches, locking only the rows of each batch.

```sh
ADMIN_DATABASE_URL=... ENVSYNC_KEYS_FILE=/path/to/keys.json node src/server/main.mjs rekey
```

`rekey` can be stopped at any point and run again: rows already under the active key are not touched, and rows it cannot open (their key is not in the file) are counted, left as they are and reported without any content. It changes no revision, so a person who has the dashboard open keeps working. Remove an old key from the file only after `rekey` reports no item it could not open and a query shows no value or secret sealed with that key (`SELECT key_id, count(*) FROM envsync_values GROUP BY key_id`).

## Restore drill

Do this before you store anything real, and again after each change to how you back up. Use synthetic values.

1. In a staging copy of the deployment, turn the vault on and save a value named `RESTORE_DRILL` with a text you will recognise, such as `canary-restore-drill`, in an environment of a test project.
2. Take the database backup and keep the key file apart, as you would in production.
3. Make an empty restore database, restore the dump there with the owner role, and run `migrate` for the release.
4. Start a server on the restore without the key file. It must refuse to start and say the database holds sealed data. If it starts, stop: the vault is not enforced.
5. Start it with a different, newly made key file. It must refuse, naming the key it does not match.
6. Start it with the real key file. Read the environment as a maintainer after Verify, and check that `RESTORE_DRILL` has the text you saved.
7. Run `scripts/check-isolation.mjs` against the restore, and `scripts/smoke-vault.mjs` against the server.
8. Record the backup age, how long the restore took and the outcome of steps 4 to 6, then remove the scratch database and the key file you made for step 5.

`scripts/smoke-vault.mjs ADDRESS` checks a running vault: it registers a synthetic person, sets up an authenticator, stores a value, reads it back after Verify, and checks that it appears in no inventory, activity or metrics answer. It needs `ENVSYNC_SETUP_CODE` (or open sign-up) and may take `ENVSYNC_METRICS_TOKEN`.

## What a compromised server can do

The key file is on the server, so a server that is fully compromised can open every value. Row-level security, the restricted database role and the audit trail limit what an application bug or a stolen database copy can do, not what an attacker running inside the server process can do. Get an independent review before storing real production values.
