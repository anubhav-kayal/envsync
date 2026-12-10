# Include secret exposure findings

Run Gitleaks as a separate, pinned scanner using its redacted JSON report mode. Keep its report local to the trusted scan environment. The report file itself may contain sensitive fields depending on the scanner version and configuration. Verify the upstream artifact before sharing it.

```sh
envsync doctor --gitleaks gitleaks-report.json
```

EnvSync imports the detector ID and repository-relative source location, then maps the observation to configured application roots. It discards matches, values, snippets, and free-text descriptions. A detector result means potential exposure. Follow your incident process for confirmation and revocation.

## Pull request policy

Generate two reports for the same scanner version and scope, one for each reviewed revision. Supply them to Guard:

```sh
envsync guard --base BASE_SHA --head HEAD_SHA --base-gitleaks base.json --head-gitleaks head.json
```

The comparison uses detector, target, and path counts to avoid treating line shifts as new exposures. It can miss a replacement in the same file when the detector count stays the same. Keep the underlying detector's own protection enabled if full leak enforcement is required.

Treat imported findings as advisory by default. Add `possible-secret-exposure` to protected policy blocking rules only when the workflow owns the reports and runs the scanner consistently. A PR-supplied report is not trusted evidence.

When the protected policy makes exposure findings blocking, Guard requires both detector reports. A missing report produces an invocation failure instead of a passing check.

Use the scanner's own failure status in CI as well. A detector that timed out or exited before it wrote its report has not supplied review evidence.
