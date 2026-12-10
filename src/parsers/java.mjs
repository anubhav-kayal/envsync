import {fileURLToPath} from 'node:url';
import {parseSources} from './process.mjs';

const program = fileURLToPath(new URL('./JavaEnv.java', import.meta.url));

export function scanJava(files) {
  const binary = process.env.ENVSYNC_JAVA ?? 'java';
  const env = {...process.env};
  for (const variable of ['CLASSPATH', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) delete env[variable];
  return parseSources(files, {
    binary, args: [program], language: 'java', timeout: 25000, env,
    serialize: sources => sources.map(source => Buffer.from(source).toString('base64') + '\n').join(''),
  });
}
