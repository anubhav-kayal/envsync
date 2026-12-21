import {execFileSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = new URL('../..', import.meta.url).pathname;

/** The commits the rehearsals upgrade from: the version before projects, and the version deployed with migration 20. */
export const preProject = 'c816ac1';
export const deployed = 'f89cf34';

export const hasCommit = ref => { try { execFileSync('git', ['-C', root, 'cat-file', '-e', ref + '^{commit}'], {stdio: 'ignore'}); return true; } catch { return false; } };

/** A test option: skip where the commit is missing, except in CI, where a missing commit fails the job in its own test. */
export const absent = ref => (hasCommit(ref) || process.env.CI ? false : 'commit ' + ref + ' is not in this clone');

/** The whole src tree of a commit, in a new folder, and the modules the rehearsals need from it. */
export async function checkout(ref) {
  const folder = mkdtempSync(join(tmpdir(), 'envsync-old-'));
  execFileSync('sh', ['-c', 'git -C "$1" archive "$2" src | tar -x -C "$3"', 'sh', root, ref, folder]);
  // The version before projects had no migrations or startup modules; those come back undefined.
  const load = name => import(pathToFileURL(join(folder, 'src/server', name)).href).catch(error => (error.code === 'ERR_MODULE_NOT_FOUND' && error.url?.endsWith('/' + name) ? undefined : Promise.reject(error)));
  return {folder, store: await load('store.mjs'), migrations: await load('migrations.mjs'), startup: await load('startup.mjs')};
}
