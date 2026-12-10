import assert from 'node:assert/strict';
import test from 'node:test';
import {verifySbom} from '../scripts/verify-sbom.mjs';

test('SBOM includes the release root and locked direct dependencies', () => {
  const manifest = {name: 'envsync', version: '0.1.0', dependencies: {yaml: '2.9.1'}};
  const root = {name: 'envsync', versionInfo: '0.1.0', SPDXID: 'SPDXRef-Root'};
  const yaml = {name: 'yaml', versionInfo: '2.9.1', SPDXID: 'SPDXRef-Yaml'};
  const document = {
    spdxVersion: 'SPDX-2.3', documentDescribes: [root.SPDXID], packages: [root, yaml],
  };
  verifySbom(document, manifest);
  assert.throws(() => verifySbom({...document, documentDescribes: []}, manifest), /different root/);
  assert.throws(() => verifySbom({...document, packages: [root]}, manifest), /locked direct dependency/);
  assert.throws(() => verifySbom({...document, spdxVersion: 'not-spdx'}, manifest), /Invalid SPDX/);
});
