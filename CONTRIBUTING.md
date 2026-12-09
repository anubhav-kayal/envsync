# Contributing

Install Node 22 or newer and Git. Run `npm ci` and `npm test` before submitting changes.

For a new source pattern, include a small fixture with its expected key and source location. Include a nearby negative example, such as a shadowed variable or a comment. Keep dynamic expressions unresolved unless the language semantics establish a literal key.

For a new policy rule, specify its evidence and severity. Test stale or incomplete inputs if they can affect the finding. Keep reports free of source excerpts and configuration values.

Use synthetic configuration in issues, examples, and tests. See [SECURITY.md](SECURITY.md) for private reports.
