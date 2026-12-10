import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const output = resolve(process.argv[2] ?? 'artifacts');
mkdirSync(output, {recursive: true});

const cli = process.env.npm_execpath;
if (!cli) throw new Error('Use npm run pack:cli to build the distributable package.');
const listing = execFileSync(process.execPath, [cli, 'pack', '--ignore-scripts', '--json', '--pack-destination', output], {
  encoding: 'utf8',
});
const [{filename, files}] = JSON.parse(listing);
for (const expected of ['src/cli.mjs', 'src/parsers/python.py', 'src/parsers/go.go', 'src/parsers/JavaEnv.java']) {
  if (!files.some(item => item.path === expected)) throw new Error('CLI package is missing ' + expected);
}
const hash = createHash('sha256').update(readFileSync(resolve(output, filename))).digest('hex');
writeFileSync(resolve(output, filename + '.sha256'), hash + '  ' + filename + '\n');
console.log(resolve(output, filename));
