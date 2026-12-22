import {useCallback, useEffect, useRef, useState} from 'react';
import {explain, roleName} from '../api';
import {Button, ButtonLink} from '../components/Button';
import {Chips} from '../components/Chips';
import {Empty} from '../components/Empty';
import {NextStep} from '../components/NextStep';
import {nextStep} from '../nextStep';
import {Notice} from '../components/Form';
import {Glyph} from '../components/State';
import {Tabs} from '../components/Tabs';
import {Tag} from '../components/Tag';
import {useToast} from '../components/Toast';
import {readinessOf} from '../readiness';
import {hrefFor, navigate} from '../router';
import {useServices} from '../services';
import type {Organization, Project, Report, Workspace} from '../types';
import {NewProject, NewWorkspace, ProjectRow, canAdd, summarize} from './DirectoryParts';
import type {ProjectCrowd} from './DirectoryParts';
import type {Row} from './DirectoryParts';
import {DeleteOrganization, OrganizationSettings} from './OrganizationSettings';
import {Start} from './Start';
import {DeleteWorkspace, WorkspaceSettings} from './WorkspaceSettings';

const remembered = 'envsync-organization';
const dismissedKey = 'envsync-next-step';
const admin = (role: string) => ['owner', 'administrator'].includes(role);

interface Group {
  workspace: Workspace;
  rows: Row[];
}

type Loaded =
  | {state: 'loading'}
  | {state: 'error'; message: string}
  | {state: 'none'}
  | {state: 'ready'; organizations: Organization[]; current: Organization; groups: Group[]; failure?: string};

/** Picks the organization the address names, else the one used last, else the first. */
function pick(organizations: Organization[], address: string | null, last: string | null): Organization | undefined {
  return organizations.find(item => item.address === address) ?? organizations.find(item => item.address === last) ?? organizations[0];
}

/**
 * The directory: the organizations you belong to, their workspaces and projects, the least ready first, with a sentence
 * about what needs attention. `address` is the organization the page asked for, if any.
 */
export function Directory({address, onOrganization}: {address: string | null; onOrganization?: (name: string | null) => void}) {
  const {call, storage} = useServices();
  const toast = useToast();
  const [loaded, setLoaded] = useState<Loaded>({state: 'loading'});
  const [filter, setFilter] = useState('all');
  const [sheet, setSheet] = useState<{kind: 'project'; workspaceId: string | null} | {kind: 'workspace'} | {kind: 'settings'} | {kind: 'delete'} | {kind: 'space'; workspace: Workspace} | {kind: 'delete-space'; workspace: Workspace} | null>(null);
  const [version, setVersion] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(() => storage.read(dismissedKey));
  const [crowd, setCrowd] = useState<Record<string, ProjectCrowd>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const reload = useCallback(() => setVersion(value => value + 1), []);
  const announce = useRef(onOrganization);
  announce.current = onOrganization;

  useEffect(() => {
    let current = true;
    /** The newest scan of a project as a report, or null when it has none or cannot be read. */
    async function latest(project: Project): Promise<{report: Report; receivedAt?: string} | null> {
      try {
        const base = '/v1/projects/' + encodeURIComponent(project.id) + '/scans';
        const {items} = await call<{items: {id: string; receivedAt?: string}[]}>('GET', base);
        const newest = items[0];
        return newest ? {report: await call<Report>('GET', base + '/' + newest.id), receivedAt: newest.receivedAt} : null;
      } catch {
        return null;
      }
    }
    async function group(workspace: Workspace): Promise<Group> {
      const {items} = await call<{items: Project[]}>('GET', '/v1/workspaces/' + encodeURIComponent(workspace.id) + '/projects');
      const rows = await Promise.all(items.map(async (project): Promise<Row> => {
        const found = await latest(project);
        return {project, workspace, ready: readinessOf(found?.report ?? null), receivedAt: found?.receivedAt};
      }));
      rows.sort((a, b) => a.ready.rank - b.ready.rank || a.project.name.localeCompare(b.project.name));
      return {workspace, rows};
    }
    (async () => {
      let organizations: Organization[];
      try {
        ({items: organizations} = await call<{items: Organization[]}>('GET', '/v1/organizations'));
      } catch (error) {
        if (current) setLoaded({state: 'error', message: explain(error)});
        return;
      }
      const chosen = pick(organizations, address, storage.read(remembered));
      if (!chosen) {
        if (current) {
          announce.current?.(null);
          setLoaded({state: 'none'});
        }
        return;
      }
      storage.write(remembered, chosen.address);
      let groups: Group[] = [];
      let failure: string | undefined;
      try {
        const {items} = await call<{items: Workspace[]}>('GET', '/v1/organizations/' + encodeURIComponent(chosen.id) + '/workspaces');
        groups = await Promise.all(items.map(group));
      } catch (error) {
        failure = explain(error);
      }
      if (!current) return;
      announce.current?.(chosen.name);
      setLoaded({state: 'ready', organizations, current: chosen, groups, failure});
    })();
    return () => { current = false; };
  }, [call, storage, address, version]);

  const ready = loaded.state === 'ready';
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready, address]);
  // Who can open each project, for the avatars. Read after the rows are drawn, and left out when it cannot be read.
  useEffect(() => {
    if (!ready) return;
    let current = true;
    call<{items: (ProjectCrowd & {project: string})[]}>('GET', '/v1/me/project-people').then(
      ({items}) => { if (current) setCrowd(Object.fromEntries(items.map(item => [item.project, {names: item.names, count: item.count}]))); },
      () => {});
    return () => { current = false; };
  }, [call, ready, version]);

  if (loaded.state === 'loading') return <><div className="head"><div><h1>Projects</h1><p role="status">Loading…</p></div></div></>;
  if (loaded.state === 'error') return <><div className="head"><div><h1>Projects</h1></div></div><Notice kind="error">{loaded.message}</Notice></>;
  if (loaded.state === 'none') return <Start />;

  const {organizations, current, groups, failure} = loaded;
  const rows = groups.flatMap(item => item.rows);
  const summary = summarize(rows);
  const matches = (row: Row) => filter === 'all' || (filter === 'not-ready' ? row.ready.rank < 2 : filter === 'ready' ? row.ready.rank === 2 : row.ready.rank === 3);
  const count = (id: string) => rows.filter(row => id === 'all' || (id === 'not-ready' ? row.ready.rank < 2 : id === 'ready' ? row.ready.rank === 2 : row.ready.rank === 3)).length;
  const writable = groups.map(item => item.workspace).filter(item => canAdd(item.role));
  const people = hrefFor('org', current.address, 'people');
  const step = failure ? null : nextStep({administrator: admin(current.role), workspaces: groups.length, writable: writable.length, rows});
  return (
    <>
      <div className="head">
        <div>
          <h1 tabIndex={-1} ref={heading}>Projects</h1>
          <p>{current.name} · {rows.length} {rows.length === 1 ? 'project' : 'projects'} in {groups.length} {groups.length === 1 ? 'workspace' : 'workspaces'} · you are {/^[aeiou]/i.test(roleName(current.role)) ? 'an' : 'a'} {roleName(current.role).toLowerCase()}</p>
        </div>
        <div className="meta">
          <ButtonLink href={people}>People</ButtonLink>
          {admin(current.role) ? <ButtonLink href={hrefFor('org', current.address, 'activity')}>Activity</ButtonLink> : null}
          <ButtonLink variant="ghost" href="#/report">Open a report by project ID</ButtonLink>
          {admin(current.role) ? <Button onClick={() => setSheet({kind: 'workspace'})}>New workspace</Button> : null}
          {admin(current.role) ? <Button variant="ghost" onClick={() => setSheet({kind: 'settings'})}>Settings</Button> : null}
          {writable.length ? <Button variant="primary" onClick={() => setSheet({kind: 'project', workspaceId: null})}>New project</Button> : null}
        </div>
      </div>
      {organizations.length > 1 ? <div className="orgs"><Tabs label="Organizations" current={current.address}
        items={organizations.map(item => ({id: item.address, label: item.name, href: hrefFor('org', item.address)}))} /></div> : null}
      {failure ? <Notice kind="error">{failure}</Notice> : null}
      {step && step.id !== dismissed ? <NextStep step={step}
        onAct={action => setSheet(action === 'workspace' ? {kind: 'workspace'} : {kind: 'project', workspaceId: null})}
        onDismiss={() => { storage.write(dismissedKey, step.id); setDismissed(step.id); }} /> : null}
      {failure || !groups.length ? null : <p className={'summary ' + summary.kind}><Glyph kind={summary.kind} /><span><b>{summary.bold}</b>{summary.rest ? ' ' + summary.rest : ''}</span></p>}
      {rows.length ? <Chips label="Filter projects" value={filter} onChange={setFilter} items={[
        {id: 'all', label: 'All', count: count('all')},
        {id: 'not-ready', label: 'Not ready', count: count('not-ready'), kind: 'miss'},
        {id: 'ready', label: 'Ready', count: count('ready'), kind: 'ok'},
        {id: 'none', label: 'No report', count: count('none'), kind: 'unk'},
      ]} /> : null}
      {!groups.length && !failure ? <Empty title="No workspace you can open yet"> 
        This organization has no workspace you can open yet. {admin(current.role) ? 'Use New workspace above to add the first one.' : 'Ask an administrator to add you to one.'}</Empty> : null}
      {groups.map(item => {
        const shown = item.rows.filter(matches);
        if (filter !== 'all' && !shown.length) return null;
        return (
          <section className="group" key={item.workspace.id} aria-labelledby={'w-' + item.workspace.id}>
            <div className="group-head">
              <h2 id={'w-' + item.workspace.id}>{item.workspace.name}</h2>
              <Tag>{roleName(item.workspace.role)}</Tag>
              {item.workspace.description ? <p>{item.workspace.description}</p> : null}
              {admin(item.workspace.role) ? <Button small variant="ghost" aria-label={'Settings of ' + item.workspace.name} onClick={() => setSheet({kind: 'space', workspace: item.workspace})}>Settings</Button> : null}
              {canAdd(item.workspace.role) ? <Button small className="right" onClick={() => setSheet({kind: 'project', workspaceId: item.workspace.id})}>Add project</Button> : null}
            </div>
            <div className="plist">
              {shown.length ? shown.map(row => <ProjectRow key={row.project.id} row={row} crowd={crowd[row.project.id]} />) : <p className="none">No projects here yet.</p>}
            </div>
          </section>
        );
      })}
      {sheet?.kind === 'settings' ? <OrganizationSettings open organization={current} onClose={() => setSheet(null)} onDelete={() => setSheet({kind: 'delete'})}
        onSaved={(saved, moved) => {
          setSheet(null);
          const ruleChanged = saved.requireSecondFactor !== undefined && saved.requireSecondFactor !== (current.requireSecondFactor === true);
          toast({message: moved ? 'The address is now ' + saved.address + '.' : ruleChanged ? (saved.requireSecondFactor ? 'Everyone in ' + saved.name + ' now needs a second factor.' : 'A second factor is no longer required in ' + saved.name + '.') : 'Saved the name ' + saved.name + '.'});
          if (moved) { storage.write(remembered, saved.address); navigate(hrefFor('org', saved.address)); } else reload();
        }} /> : null}
      {sheet?.kind === 'delete' ? <DeleteOrganization organization={current} onClose={() => setSheet(null)}
        onDone={() => { storage.write(remembered, ''); toast({message: current.name + ' is deleted.'}); navigate('#/'); reload(); }} /> : null}
      {sheet?.kind === 'space' ? <WorkspaceSettings workspace={sheet.workspace} onClose={() => setSheet(null)} onDelete={() => setSheet({kind: 'delete-space', workspace: sheet.workspace})}
        onSaved={saved => { setSheet(null); reload(); toast({message: 'Saved ' + saved.name + '.'}); }} /> : null}
      {sheet?.kind === 'delete-space' ? <DeleteWorkspace workspace={sheet.workspace} onClose={() => setSheet(null)}
        onDone={() => { setSheet(null); reload(); toast({message: sheet.workspace.name + ' is deleted.'}); }} /> : null}
      <NewProject open={sheet?.kind === 'project'} workspaces={writable} workspaceId={sheet?.kind === 'project' ? sheet.workspaceId : null} onClose={() => setSheet(null)} onDone={() => setSheet(null)} />
      <NewWorkspace open={sheet?.kind === 'workspace'} organizationId={current.id} onClose={() => setSheet(null)}
        onDone={name => { setSheet(null); reload(); toast({message: 'Workspace ' + name + ' added.'}); }} />
    </>
  );
}
