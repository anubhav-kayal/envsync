# Evidence and policy

EnvSync treats a reference, a contract requirement, and an inventory observation as three independent facts.

## Reference coverage

A confirmed reference comes from a recognized JavaScript or TypeScript syntax pattern with a literal environment key. A confirmed reference does not establish that the code path executes.

A dynamic lookup or an unsupported binding may appear as unresolved or have no reported reference. A skipped file contributes no evidence. Check the coverage section when interpreting a report.

## Inventory observations

An inventory scope identifies one target from the collector's perspective. It can represent a provider environment, a deployment namespace, or an explicit export from a trusted process.

- Present means the key occurs in the supplied fresh inventory for that scope.
- Absent means a fresh, complete inventory for that scope omits a required key.
- Unknown means EnvSync lacks the evidence necessary to make either claim.

An unknown check carries a reason: `no-inventory-for-scope`, `stale-inventory`, `inventory-dated-in-future`, `partial-inventory`, `key-not-covered`, or `binding-not-checkable`. A snapshot is stale after 24 hours unless `--max-age HOURS` sets a different limit.

An inventory is an observation. Its contents do not verify application runtime wiring, credential validity, or authorization. EnvSync accepts an inventory file supplied by the caller; the caller is responsible for its provenance.

## Public prefixes

A key marked `x-envsync-sensitive` is flagged when its name starts with a prefix that bundlers expose to client code: `NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `GATSBY_`, or `PUBLIC_`.

## Policy

Guard compares findings by rule, target, and variable key so line shifts do not create new findings. Findings still include exact source locations when a supported reference exists.

The base revision establishes protected target mappings and required keys. Guard flags deletion of a protected target, a changed source root or inventory scope, and removal of an existing requirement.

Readiness and Guard policy outcomes are separate. An unknown result can accompany a successful exit. Select a deployment enforcement policy appropriate to your inventory coverage.

Exit status 0 indicates successful execution without a configured policy violation. Exit status 1 indicates a blocking Guard finding or a validation error. Exit status 2 indicates an invocation or execution failure.

## Review contract changes

Compare a single target across two immutable revisions.

```sh
envsync diff --base-ref BASE_SHA --head-ref HEAD_SHA --component billing --environment production
```

The diff reports property additions, removals, and changes to supported validation and sensitivity fields. It contains no configuration values.

Guard can flag type changes, stricter length or numeric bounds, newly required formats, removal of a sensitive annotation, and removal of an optional declaration still referenced in the target. A tightening is a potential breaking change. Existing values may already satisfy the new contract.

Start with advisory review before making contract tightening a required check for an existing repository.
