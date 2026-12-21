# The vault from the command line

These commands read and write the values stored in an EnvSync vault with an access key. They need a server with accounts and the vault on, and no sign-in or second-factor prompt: the key stands for its owner, and each read is recorded in the project's activity.

Put the key in the job's secret store as `ENVSYNC_ACCESS_KEY`. It is read from the environment only, never from an option, so it is not in a process list. Make it under your account with the permissions the job needs:

| Command | Permissions | Role of the key's owner |
|---|---|---|
| `pull`, `run --pull` | `values:read` | consumer or above |
| `push` | `values:write` and `reports:read` (the plan reads names) | maintainer or above |
| `search`, `inventory` with `provider: "envsync"` | `reports:read` | viewer or above |

The address is HTTPS, or HTTP on a loopback address for development. No command ever prints a value in a message, and a server's answer is never quoted in an error.

## pull

```sh
envsync pull --address https://envsync.example.org --project billing --environment production > .env
envsync pull --address https://envsync.example.org --project billing --environment production --out .env
```

Writes the environment as dotenv, in the order it is stored. With `--out` the file must not exist, and is created readable by its owner only; an existing file or a link is never written through. An environment at its size limit (4 MiB of names and values) is accepted.

The file is for dotenv loaders. It loads unchanged in Node's `--env-file` and `util.parseEnv` and in EnvSync's own reader; it is tested against those only. Other loaders differ: python-dotenv reads `\\` and `\'` inside single quotes as escapes and has no backtick form, so a value with a backslash or a backtick may read back changed there.

**Never source the file in a shell** (`. ./.env`, `set -a; source .env`). A shell runs a backtick as a command, and a stored value can hold one. Use `run --pull`, which passes values without a file. `pull` prints a warning on standard error when a value holds a backtick.

The file loads unchanged in Node's `--env-file` and `util.parseEnv`. Plain values are double-quoted, with a line break written as `\n`. A value with a backslash, a double quote or a dollar sign is single-quoted, so no loader expands it; if it also has a single quote it is wrapped in backticks. Two kinds of value cannot be written so every loader reads them back exactly: a value with a carriage return, and a value that holds a single quote, a backtick and one of the characters above. They keep an escaped double-quoted form that EnvSync's own reader reads exactly and Node's does not, and `pull` names them (never their values) on standard error.

## push

```sh
envsync push --address https://envsync.example.org --project billing --environment production --file new.env
envsync push ... --file new.env --apply
```

Without `--apply` it prints which names the file would add and which it would overwrite, and stores nothing. A name the environment already holds counts as overwritten without looking at the value, because that would mean reading it. Stored names the file does not mention stay as they are. With `--apply` the values are stored in one save against the revision the plan was made on, so a change made meanwhile stores nothing and asks for a new plan.

A line whose meaning depends on the loader stops the whole push, with its line number and name: an unclosed quote, a `$NAME` that a shell would expand, a repeated name, or an unquoted `#` with no space before it. Quote the value, or remove the line.

## run --pull

```sh
envsync run --pull --address https://envsync.example.org --project billing \
  --component web --environment production -- npm start
```

Reads the values, checks them against the contract of one target in the repository (as `run --dotenv` does), and passes only the names that contract declares to the child, without a file. The access key and everything else in your environment stay out of the child. Add `--vault-environment SLUG` when the vault environment's address differs from the contract's environment name.

## search and inventory

```sh
envsync search database --address https://envsync.example.org --project billing
envsync inventory --config collector.json
```

`search` lists the names that contain the text, with their state in each environment. `collector.json` for the vault is `{"provider": "envsync", "address": "https://envsync.example.org", "project": "billing", "environment": "production", "scope": "production"}`; `scope` is optional. The result is an inventory of live names, without values, for `doctor`, `guard` and `drift`. Names with a dot or hyphen are stored but left out, because no contract can declare them; for the same reason `search` finds only names that contain letters, digits and underscores.
