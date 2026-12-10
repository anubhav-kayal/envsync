# Inventory drift

Compare metadata inventories with:

```sh
envsync diff --from staging.inventory.json --to production.inventory.json
```

The report identifies which captured observation includes a key and which observation omits it. Omission from a partial inventory remains unknown. The comparison is historical: it does not assert that either observation matches a currently deployed workload.

## Approved environment differences

If a variable intentionally exists in only one environment, pass a reviewable exception file.

```sh
envsync diff --from staging.inventory.json --to production.inventory.json --exceptions approved-drift.json --json
```

```json
{
  "exceptions": [
    {
      "key": "CHECKOUT_EXPERIMENT",
      "presentIn": "staging",
      "absentIn": "production",
      "owner": "billing",
      "reason": "Feature is being tested in staging",
      "expiresAt": "2027-01-15T00:00:00Z"
    }
  ]
}
```

An approval applies to exactly one key and one direction between two scopes. It expires at the timestamp, and it never converts an incomplete observation into evidence of absence. Approved differences are still reported so reviewers can see what was accepted. The source file keeps the owner and reason together. Machine-readable reports include the owner and expiry but omit free-text reasons.

Approvals are for inventory comparison. They do not change the required-key rules used by Doctor or Guard.

Compare schema changes separately with `envsync diff --base-ref SHA --head-ref SHA --component NAME --environment NAME`. This distinguishes changes in expectations from differences in observed keys. See [the contract evidence guide](evidence.md).

## Using drift reports in CI

Run the comparison in a trusted job after both observations are available. Compare like-for-like scopes so a deployment mapping difference cannot look like a missing provider key.

Use JSON output to distinguish `approved-difference`, `absent-at-snapshot`, and `unknown`. The diff command reports all three without making deployment decisions. Use Guard or a trusted deployment workflow to enforce required configuration separately.

Keep the exception file under normal review with an owner who can confirm the reason and end date. Remove exceptions when the deployment differences are resolved. A repeated comparison with the same inventories can change after the exception expires.
