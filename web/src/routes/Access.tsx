import {useCallback, useEffect, useState} from 'react';
import {explain, roleName} from '../api';
import {Empty} from '../components/Empty';
import {Button} from '../components/Button';
import {Select} from '../components/Field';
import {ConfirmSheet} from '../components/ConfirmSheet';
import {Notice} from '../components/Form';
import {PersonRow} from '../components/PersonRow';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {Tag} from '../components/Tag';
import {useToast} from '../components/Toast';
import {navigate} from '../router';
import {useServices} from '../services';
import type {Member, ProjectRecord, Workspace} from '../types';
import {FileCredentials} from './AccessCredentials';
import {Keys} from './Keys';
import {useAct} from './useAct';

/**
 * Who reaches a project, and what each of them can read, worked out from the roles. The owner and administrators reach
 * every project; a workspace member reaches an unrestricted one, and a restricted one only when listed for it. A viewer
 * sees names and readiness; a consumer and a maintainer can also read stored values.
 */
export function reach(project: {restricted: boolean}, organization: readonly Member[], workspace: readonly Member[], listed: ReadonlySet<string>) {
  const reaching: (Member & {why: string; values: boolean})[] = [];
  const waiting: (Member & {why: string})[] = [];
  for (const person of organization) {
    if (person.role === 'owner' || person.role === 'administrator') {
      reaching.push({...person, why: roleName(person.role) + ' of the organization, who reaches every project', values: true});
    }
  }
  for (const person of workspace) {
    const can = !project.restricted || listed.has(person.userId);
    const row = {...person, why: roleName(person.role) + ' in the workspace' + (project.restricted ? ', listed for this project' : ''), values: person.role !== 'viewer'};
    if (can) reaching.push(row);
    else waiting.push({...person, why: roleName(person.role) + ' in the workspace, not listed for this restricted project'});
  }
  return {reaching, waiting};
}

const person = (item: Member) => item.name || item.email || 'Unnamed person';

type Sheet = 'restrict' | 'move' | 'delete' | null;

/** The access view of a project: who can see its names, who can read its values and why, and the controls of an administrator. */
export function Access({project, onChanged}: {project: ProjectRecord; onChanged: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const act = useAct();
  const admin = ['owner', 'administrator'].includes(project.role);
  const base = '/v1/projects/' + encodeURIComponent(project.id);
  const [people, setPeople] = useState<{reaching: ReturnType<typeof reach>['reaching']; waiting: ReturnType<typeof reach>['waiting']; listed: Set<string>} | null>(null);
  const [spaces, setSpaces] = useState<Workspace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [target, setTarget] = useState('');

  const load = useCallback(async () => {
    if (!admin) return;
    try {
      const [org, space, listed] = await Promise.all([
        call<{items: Member[]}>('GET', '/v1/organizations/' + encodeURIComponent(project.organizationId) + '/members'),
        call<{items: Member[]}>('GET', '/v1/workspaces/' + encodeURIComponent(project.workspaceId) + '/members'),
        call<{items: Member[]}>('GET', base + '/people'),
      ]);
      const set = new Set(listed.items.map(item => item.userId));
      setPeople({...reach(project, org.items, space.items, set), listed: set});
      setError(null);
    } catch (failure) {
      setError(explain(failure));
    }
    try {
      const all = await call<{items: Workspace[]}>('GET', '/v1/organizations/' + encodeURIComponent(project.organizationId) + '/workspaces');
      setSpaces(all.items.filter(item => item.id !== project.workspaceId));
    } catch {
      // Without the list there is nothing to move to; deleting is still offered.
    }
  }, [admin, call, base, project]);
  useEffect(() => { void load(); }, [load]);

  async function change(path: string, method: string, body: unknown, message: string) {
    setError(null);
    try {
      await act(async () => {
        await call(method, path, body);
        onChanged();
        await load();
        toast({message});
      });
    } catch (failure) {
      setError(explain(failure));
    }
  }

  const state = project.restricted
    ? <p className="plain"><Tag restricted>Restricted</Tag> Only the owner, administrators and the people listed below reach this project.</p>
    : <p className="plain"><State kind="unk">Open to the workspace</State> Everyone in the workspace reaches this project, as their role in the workspace allows.</p>;
  const keys = ['owner', 'administrator', 'maintainer'].includes(project.role)
    ? <Keys project={project.id} title="Service keys" purpose={'A service key belongs to ' + project.name + ', not to a person, so a pipeline keeps working when people come and go. It reaches this project only.'} /> : null;
  if (!admin) {
    return (
      <div className="stack-page">
        <section className="card" aria-labelledby="access-title">
          <h2 id="access-title">Access to {project.name}</h2>
          <div className="body">{state}<p className="plain">Your role here is <strong>{roleName(project.role)}</strong>. Only administrators see who else has access.</p></div>
        </section>
        {keys}
      </div>
    );
  }
  const chosen = spaces.find(item => item.id === target)?.id ?? spaces[0]?.id ?? '';
  return (
    <div className="stack-page">
      <section className="card" aria-labelledby="access-title">
        <h2 id="access-title">Access to {project.name}</h2>
        <div className="body">
          {state}
          {error ? <Notice kind="error">{error}</Notice> : null}
          <div className="rowx">
            <Button onClick={() => setSheet('restrict')}>{project.restricted ? 'Lift the restriction' : 'Restrict to listed people'}</Button>
            {spaces.length ? <Button onClick={() => setSheet('move')}>Move project</Button> : null}
            <Button variant="danger" onClick={() => setSheet('delete')}>Delete project</Button>
          </div>
        </div>
      </section>
      {people ? (
        <section className="card" aria-label={'Who can reach ' + project.name}>
          <h2>Who can reach it</h2>
          <div className="body">
            {people.reaching.length ? null : <Empty title="Nobody reaches this project yet">The owner and administrators of the organization always do.</Empty>}
            <ul className="plist-body">
              {people.reaching.map(item => (
                <PersonRow key={item.userId} name={item.name} email={item.email}>
                  <span className="role">
                    <span className="hint">{item.why}</span>
                    <State kind="ok">Names and readiness</State>
                    <State kind={item.values ? 'stored' : 'unk'}>{item.values ? 'Stored values' : 'No stored values'}</State>
                    {project.restricted && people.listed.has(item.userId)
                      ? <Button small aria-label={'Take off ' + person(item) + ' from this project'} onClick={() => void change(base + '/people/' + encodeURIComponent(item.userId), 'DELETE', undefined, person(item) + ' is off this project.')}>Take off</Button> : null}
                  </span>
                </PersonRow>
              ))}
            </ul>
            {people.waiting.length ? (
              <>
                <h3 className="part-title">In the workspace, not listed</h3>
                <ul className="plist-body">
                  {people.waiting.map(item => (
                    <PersonRow key={item.userId} name={item.name} email={item.email}>
                      <span className="role">
                        <span className="hint">{item.why}</span>
                        <Button small aria-label={'List ' + person(item) + ' for this project'} onClick={() => void change(base + '/people/' + encodeURIComponent(item.userId), 'PUT', undefined, person(item) + ' is listed for this project.')}>List for project</Button>
                      </span>
                    </PersonRow>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        </section>
      ) : null}
      {keys}
      <FileCredentials project={project} base={base} onChanged={onChanged} />
      <SheetForm open={sheet === 'restrict'} title={project.restricted ? 'Lift the restriction' : 'Restrict ' + project.name}
        purpose={project.restricted ? 'Everyone in the workspace will reach it again.' : 'Only the owner, administrators and people you list will reach it.'}
        submit={project.restricted ? 'Lift the restriction' : 'Restrict to listed people'} busy="Saving…" onClose={() => setSheet(null)} onDone={() => setSheet(null)}
        run={() => act(async () => { await call('PUT', base + '/restriction', {restricted: !project.restricted}); onChanged(); await load(); toast({message: project.restricted ? 'The restriction is lifted.' : 'The project is restricted.'}); })}>
        <p className="plain">{project.restricted ? 'Lift the restriction on ' : 'Restrict '}{project.name}?</p>
      </SheetForm>
      <SheetForm open={sheet === 'move'} title={'Move ' + project.name} purpose="Its reports and history move with it. Who reaches it follows the new workspace." submit="Move project" busy="Moving…"
        onClose={() => setSheet(null)} onDone={() => setSheet(null)}
        run={() => act(async () => { await call('POST', base + '/move', {workspaceId: chosen}); onChanged(); await load(); toast({message: 'The project is moved.'}); })}>
        <Select label="Move to the workspace" name="workspace" value={chosen} onChange={event => setTarget(event.target.value)} options={spaces.map(item => ({value: item.id, label: item.name}))} />
      </SheetForm>
      <ConfirmSheet open={sheet === 'delete'} name={project.name} consequence="Its reports, scans and history are deleted for good. File credentials for it stop working."
        run={() => act(async () => { await call('DELETE', base); toast({message: project.name + ' is deleted.'}); navigate('#/'); })}
        onClose={() => setSheet(null)} onDone={() => setSheet(null)} />
    </div>
  );
}
