import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export function verifySbom(document, manifest) {
  if (document?.spdxVersion !== 'SPDX-2.3' || !Array.isArray(document.packages)
    || !Array.isArray(document.documentDescribes)) throw new Error('Invalid SPDX inventory.');
  const root = document.packages.find(item => document.documentDescribes.includes(item.SPDXID));
  if (root?.name !== manifest.name || root.versionInfo !== manifest.version) {
    throw new Error('SPDX inventory describes a different root package.');
  }
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (!document.packages.some(item => item.name === name && item.versionInfo === version)) {
      throw new Error('SPDX inventory lacks a locked direct dependency.');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? 'artifacts/envsync.spdx.json';
  const manifest = new URL('../package.json', import.meta.url);
  try {
    const objects = await Promise.all([file, manifest].map(async input => JSON.parse(await readFile(input, 'utf8'))));
    verifySbom(...objects);
    console.log('SPDX inventory names the CLI and its locked direct dependencies.');
  } catch {
    console.error('Could not verify the SPDX inventory.');
    process.exitCode = 1;
  }
}
