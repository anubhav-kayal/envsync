import {fileURLToPath} from 'node:url';
import {parseSources} from './process.mjs';

const program = fileURLToPath(new URL('./go.go', import.meta.url));

export function scanGo(files) {
  const parser = process.env.ENVSYNC_GO_PARSER;
  return parseSources(files, {
    binary: parser || 'go', args: parser ? [] : ['run', program], language: 'go', timeout: 30000,
    env: {...process.env, GOENV: 'off', GOTOOLCHAIN: 'local', GO111MODULE: 'off',
      GOPROXY: 'off', GOSUMDB: 'off', GOFLAGS: '', CGO_ENABLED: '0'},
  });
}
