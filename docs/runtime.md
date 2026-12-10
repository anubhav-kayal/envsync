# Run an application with validated configuration

Use a trusted, explicit target. EnvSync checks values against the committed contract before starting the child process.

```sh
envsync run --component app --environment development --dotenv .env -- node server.js
```

Use `--dotenv -` to receive a bounded dotenv stream from a trusted upstream publisher over stdin. This supports runtime injection without writing a dotenv file.

```sh
trusted-config-export | envsync run --component app --environment development --dotenv - -- node server.js
```

## Dotenv syntax

Each assignment takes one line, with an optional `export`.

- Single-quoted values are literal, including `$`.
- Double-quoted values accept the escapes `\"`, `\\`, `\$`, `\n`, `\r`, and `\t`.
- Unquoted values end at a `#` comment.

Variable and command substitution, other escapes, and multiline values are reported as `unsupported-dotenv-line`.

When using a provider command in a pipeline, enable your shell's pipeline failure handling. Alternatively, use the provider's native execution wrapper when it already handles delivery, leases, or authentication.

The child receives values for declared contract keys and a small host baseline such as PATH, temporary-directory, and locale variables. EnvSync launches the command directly without invoking a shell. Use an explicit executable for commands that depend on shell wrappers. The command inherits ordinary output streams and its exit status is propagated.

Choose the child executable and working directory carefully. An untrusted app can disclose anything in its environment, and privileged host processes can inspect it. EnvSync does not print values itself. For secrets used by production services, configure native delivery and rotation in the underlying provider.
