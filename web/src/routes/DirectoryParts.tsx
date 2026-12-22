import {useState} from 'react';
import {roleName} from '../api';
import {ago} from '../readiness';
import type {ProjectReadiness} from '../readiness';
import {AvatarStack} from '../components/Avatar';
import {Fingerprint} from '../components/Fingerprint';
import {Field, Select} from '../components/Field';
import {SheetForm} from '../components/SheetForm';
import {Glyph, State} from '../components/State';
import {Tag} from '../components/Tag';
import {hrefFor, navigate} from '../router';
import {useServices} from '../services';
import type {Project, Workspace} from '../types';

export interface Row {
  project: Project;
  workspace: Workspace;
  ready: ProjectReadiness;
  receivedAt?: string;
}

/** The people who can open a project: some of their names, and how many there are in all. */
export interface ProjectCrowd {
  names: string[];
  count: number;
}

/** A person who can add to a workspace: anyone above a consumer. */
export const canAdd = (role: string): boolean => ['owner', 'administrator', 'maintainer'].includes(role);

const arrow = <svg className="arrow" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;

/** One project: its name, a mini strip per environment, where it stands in words, who can open it, and when it last reported. */
export function ProjectRow({row, crowd}: {row: Row; crowd?: ProjectCrowd}) {
  const {project, ready} = row;
  return (
    <a className="prow" href={hrefFor('project', project.id)}>
      <span className="pname">
        <b>{project.name}{project.restricted ? <Tag restricted><Glyph kind="stored" />Restricted</Tag> : null}</b>
        {project.description ? <small>{project.description}</small> : null}
      </span>
      <span className="envs" aria-hidden="true">
        {ready.strips.length
          ? ready.strips.slice(0, 3).map(strip => <span key={strip.name} className="env-line"><span>{strip.label}</span><Fingerprint mini cells={strip.cells} /></span>)
          : <span className="empty-env" />}
      </span>
      <span><State kind={ready.kind}>{ready.sentence}</State></span>
      <span className="people">{crowd?.names.length ? <AvatarStack people={crowd.names} total={crowd.count} /> : null}</span>
      <span className="when">{ago(row.receivedAt)}</span>
      {arrow}
    </a>
  );
}

/** The one sentence at the top: what needs attention, and where. */
export function summarize(rows: readonly Row[]): {kind: 'miss' | 'unk' | 'ok'; bold: string; rest: string} {
  const plural = (count: number, word: string) => count + ' ' + word + (count === 1 ? '' : 's');
  const bad = rows.filter(row => row.ready.rank < 2);
  const none = rows.filter(row => row.ready.rank === 3);
  if (!rows.length) return {kind: 'unk', bold: 'No projects yet.', rest: 'Add one to see whether it is ready.'};
  if (!bad.length && !none.length) return {kind: 'ok', bold: 'Every project is ready.', rest: ''};
  const lines = [
    ...bad.filter(row => row.ready.missing).slice(0, 2).map(row => row.project.name + ' is missing ' + plural(row.ready.missing, 'variable')),
    ...(none.length ? [none.slice(0, 2).map(row => row.project.name).join(' and ') + (none.length > 2 ? ' and ' + (none.length - 2) + ' more' : '') + (none.length === 1 ? ' has' : ' have') + ' not reported yet'] : []),
  ];
  return {
    kind: bad.length ? 'miss' : 'unk',
    bold: bad.length ? plural(bad.length, 'project') + (bad.length === 1 ? ' is' : ' are') + ' not ready.' : plural(none.length, 'project') + (none.length === 1 ? ' has' : ' have') + ' not reported.',
    rest: bad.length || none.length > 0 ? lines.join('; ') + '.' : '',
  };
}

/** The sheet that adds a project to a workspace you can add to; opening it from a group preselects that workspace. */
export function NewProject({open, workspaces, workspaceId, onClose, onDone}: {open: boolean; workspaces: readonly Workspace[]; workspaceId: string | null; onClose: () => void; onDone: () => void}) {
  const {call} = useServices();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState('');
  const target = workspaces.find(item => item.id === (chosen || workspaceId))?.id ?? workspaces[0]?.id ?? '';
  return (
    <SheetForm open={open} title="New project" purpose="A project holds environments and the evidence that they are ready." submit="Add project" busy="Adding…" onClose={onClose}
      run={async () => {
        const made = await call<{id: string}>('POST', '/v1/workspaces/' + encodeURIComponent(target) + '/projects', {name: name.trim()});
        setName('');
        onDone();
        navigate(hrefFor('project', made.id));
      }}>
      {workspaces.length > 1 ? <Select label="Workspace" name="workspace" value={target} onChange={event => setChosen(event.target.value)} options={workspaces.map(item => ({value: item.id, label: item.name + ' · ' + roleName(item.role)}))} /> : null}
      <Field label="Project name" name="project" required maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
    </SheetForm>
  );
}

/** The sheet that adds a workspace to the organization. */
export function NewWorkspace({open, organizationId, onClose, onDone}: {open: boolean; organizationId: string; onClose: () => void; onDone: (name: string) => void}) {
  const {call} = useServices();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  return (
    <SheetForm open={open} title="New workspace" purpose="A workspace groups projects and decides who can reach them." submit="Add workspace" busy="Adding…" onClose={onClose}
      run={async () => {
        await call('POST', '/v1/organizations/' + encodeURIComponent(organizationId) + '/workspaces', {name: name.trim(), description: description.trim()});
        const added = name.trim();
        setName('');
        setDescription('');
        onDone(added);
      }}>
      <Field label="Workspace name" name="workspace" required maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
      <Field label="Description" name="description" maxLength={500} autoComplete="off" value={description} onChange={event => setDescription(event.target.value)} hint="Optional." />
    </SheetForm>
  );
}
