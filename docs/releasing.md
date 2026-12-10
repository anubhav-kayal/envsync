# Build and verify a CLI release

The packaging workflow prepares an npm archive, a SHA-256 manifest, and a dependency inventory. CI signs build provenance using GitHub artifact attestations. The workflow builds only the default branch and does not publish a package or change repository tags.

## Local build

```sh
npm ci --ignore-scripts
npm test
npm run pack:cli
npm run check:cli
npm sbom --sbom-format=spdx --omit=dev > artifacts/envsync.spdx.json
node scripts/verify-sbom.mjs
```

The package smoke test verifies the checksum, installs the artifact in a temporary directory, and exercises first-run CLI commands against a scratch repository. Python, Go, and Java scanners use optional toolchains. Verify availability and behavior on supported platforms separately.

## Maintainer workflow

1. Review test results for the intended revision and resolve dependency findings.
2. Run **Build CLI release artifact** on the default branch. The job uses a locked dependency install without package scripts.
3. Download the workflow artifact and verify the package. Replace `OWNER/REPOSITORY` with the intended trusted project.
4. After project maintainers approve the distribution, attach the verified artifact and checksum to the intended release without rebuilding them.

```sh
gh attestation verify artifacts/envsync-0.1.0.tgz --repo OWNER/REPOSITORY
npm run verify:cli -- artifacts/envsync-0.1.0.tgz
npm install --global ./artifacts/envsync-0.1.0.tgz
envsync --help
```

The provenance verification establishes where the package was built. An unsigned checksum alone can detect accidental corruption but cannot authenticate a publisher. Prefer comparing the attestation to the reviewed release workflow.

The package remains private to prevent accidental npm registry publication. A GitHub release artifact is installable directly as a tarball. Package registry distribution requires a namespace and publication credentials controlled by the maintainers.
