import {closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {EnvSyncError, parseJson} from './errors.mjs';
import {readProjects} from './server/report.mjs';

const groupPattern = /^[A-Za-z0-9][\w.-]{0,99}$/;
const subjectPattern = /^[^\x00-\x1f\x7f]{1,255}$/;

function load(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new EnvSyncError('Expected a regular configuration file.');
  return readFileSync(file, 'utf8');
}

export function projectDirectory(raw) {
  const projects = readProjects(raw);
  return parseJson(raw, 'The projects file').map(item => {
    const {organization = 'default', workspace = 'default'} = item;
    if (typeof organization !== 'string' || !groupPattern.test(organization)
      || typeof workspace !== 'string' || !groupPattern.test(workspace)) throw new EnvSyncError('Invalid project grouping.');
    return {id: item.id, organization, workspace, maintainerEnabled: Boolean(projects.get(item.id).maintainer)};
  });
}

function acquire(path) {
  const lock = path + '.envsync.lock';
  const fd = openSync(lock, 'wx', 0o600);
  closeSync(fd);
  return () => unlinkSync(lock);
}

function replace(path, document) {
  const temporary = join(dirname(path), '.envsync-access-' + randomBytes(12).toString('hex'));
  try {
    writeFileSync(temporary, JSON.stringify(document, null, 2) + '\n', {flag: 'wx', mode: 0o600});
    const fd = openSync(temporary, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
}

export function memberUpdate(document, projects, command, {subject, project, role}) {
  if (typeof subject !== 'string' || !subjectPattern.test(subject) || !projects.has(project)
    || (command === 'grant' && !['viewer', 'maintainer'].includes(role))
    || (command === 'revoke' && role !== undefined)
    || !['grant', 'revoke'].includes(command)) throw new EnvSyncError('Invalid membership selection.');
  if (!document || typeof document.members !== 'object' || !document.members || Array.isArray(document.members)) {
    throw new EnvSyncError('Invalid OIDC membership file.');
  }
  const members = new Map(Object.entries(document.members));
  for (const [id, entries] of members) {
    if (!subjectPattern.test(id) || !Array.isArray(entries)) throw new EnvSyncError('Invalid OIDC membership.');
    const seen = new Set();
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry?.project;
      const memberRole = typeof entry === 'string' ? 'viewer' : entry?.role;
      if (!projects.has(name) || !['viewer', 'maintainer'].includes(memberRole) || seen.has(name)) {
        throw new EnvSyncError('Invalid OIDC membership.');
      }
      seen.add(name);
    }
  }
  const entries = members.get(subject) ?? [];
  const remaining = entries.filter(entry => (typeof entry === 'string' ? entry : entry.project) !== project);
  if (command === 'revoke' && remaining.length === entries.length) throw new EnvSyncError('No matching membership.');
  if (command === 'grant') remaining.push({project, role});
  if (remaining.length) members.set(subject, remaining);
  else members.delete(subject);
  return {...document, members: Object.fromEntries(members)};
}

export function manageAccess(command, values) {
  const projectData = load(values.projects);
  if (command === 'list') return {projects: projectDirectory(projectData)};
  const projects = readProjects(projectData);
  if (!values.oidc) throw new EnvSyncError('Select an OIDC configuration file.');
  const oidc = resolve(values.oidc);
  if (oidc === resolve(values.projects)) throw new EnvSyncError('Use separate configuration files.');
  const release = acquire(oidc);
  try {
    const source = parseJson(load(oidc), 'The OIDC file');
    const updated = memberUpdate(source, projects, command, values);
    replace(oidc, updated);
    return {project: values.project, subject: values.subject,
      status: command === 'grant' ? 'granted' : 'revoked', reloadRequired: true};
  } finally {
    release();
  }
}
