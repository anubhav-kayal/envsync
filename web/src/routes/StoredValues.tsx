import {useCallback, useEffect, useState} from 'react';
import type {KeyboardEvent} from 'react';
import {ApiError, explain} from '../api';
import {Button} from '../components/Button';
import {Empty} from '../components/Empty';
import {hrefFor} from '../router';
import {Area, Field} from '../components/Field';
import {Notice} from '../components/Form';
import {SecretValue} from '../components/SecretValue';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {StoredEnvironment} from '../types';
import {formatDotenv} from '../../../src/dotenv.mjs';
import {nameShape, maxValueLength} from '../../../src/vault-limits.mjs';
import {PendingRail} from './PendingRail';
import {ImportSheet} from './ImportSheet';
import {LeaveGuard} from './LeaveGuard';
import {Conflict, ReviewSheet} from './ReviewSheet';
import type {Pending} from './PendingRail';
import {UseFromJob} from './UseFromJob';
import {useAct} from './useAct';

/** How long values stay in the page once read: the same ten minutes the second-factor check lasts. */
export const keepMs = 10 * 60 * 1000;

/**
 * The names an environment holds, each as a hidden value. Showing one reads the environment's values through the
 * server, which asks for the second factor first (the check opens in place and the reveal then goes on). The values
 * live only in this component's memory: Hide drops one from the page, Lock drops them all and ends the check on this
 * session at once, and they are dropped after ten minutes anyway. Nothing is written to browser storage.
 */
export function StoredValues({project, env, canWrite = false, onSaved}: {project: string; env: StoredEnvironment; canWrite?: boolean; onSaved?: () => void}) {
  const {call, download} = useServices();
  const act = useAct();
  const toast = useToast();
  const path = '/v1/projects/' + encodeURIComponent(project) + '/environments/' + encodeURIComponent(env.slug) + '/values';
  const [names, setNames] = useState<string[] | null>(null);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const [editing, setEditing] = useState<{name: string; fresh: boolean} | null>(null);
  const [draft, setDraft] = useState('');
  const [label, setLabel] = useState('');
  const [revision, setRevision] = useState(env.revision);
  const [stamps, setStamps] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [importing, setImporting] = useState(false);

  /** Reads the names again with when each was stored, and keeps them as what this page has seen. */
  const readNames = useCallback(async () => {
    const data = await call<{revision?: number; names: (string | {name: string; updatedAt?: string})[]}>('GET', path + '?format=names');
    const listed = data.names.map(item => typeof item === 'string' ? {name: item} : item);
    return {names: listed.map(item => item.name).sort(), revision: data.revision ?? env.revision,
      stamps: Object.fromEntries(listed.flatMap(item => item.updatedAt ? [[item.name, item.updatedAt]] : []))};
  }, [call, path, env.revision]);
  const adopt = useCallback((seen: Awaited<ReturnType<typeof readNames>>) => { setNames(seen.names); setRevision(seen.revision); setStamps(seen.stamps); }, []);
  useEffect(() => {
    let current = true;
    readNames().then(seen => { if (current) adopt(seen); }, error => { if (current) setProblem(explain(error)); });
    return () => { current = false; };
  }, [readNames, adopt]);

  const forget = useCallback(() => { setValues(null); setShown([]); }, []);
  useEffect(() => {
    if (!values) return;
    const timer = setTimeout(forget, keepMs);
    return () => clearTimeout(timer);
  }, [values, forget]);

  function reveal(name: string) {
    setProblem(null);
    // A name with a pending value shows that value; nothing is read for it.
    if (pending[name]?.kind === 'set') { setShown(list => [...list, name]); return; }
    setBusy(name);
    act(async () => {
      const read = values ?? (await call<{values: Record<string, string>}>('GET', path + '?format=json')).values;
      setValues(read);
      setShown(list => list.includes(name) ? list : [...list, name]);
    }).catch(error => setProblem(explain(error))).finally(() => setBusy(null));
  }
  /** The stored environment as dotenv text. Reading it is what the second-factor check guards, and it is recorded once. */
  async function exported(use: (text: string, count: number) => Promise<void> | void) {
    setProblem(null);
    setBusy('*');
    await act(async () => {
      const read = values ?? (await call<{values: Record<string, string>}>('GET', path + '?format=json')).values;
      setValues(read);
      await use(formatDotenv(Object.entries(read)), Object.keys(read).length);
    }).catch(error => setProblem(explain(error))).finally(() => setBusy(null));
  }
  const copyAll = () => exported(async (text, count) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({message: 'Copied ' + count + (count === 1 ? ' value' : ' values') + ' as dotenv text. Waiting edits are not included. The clipboard keeps them until you copy something else.'});
    } catch {
      setProblem('Copying was refused by the browser. Use Download instead.');
    }
  });
  const downloadAll = () => exported((text, count) => {
    download(env.slug + '.env', text);
    toast({message: 'Downloaded ' + count + (count === 1 ? ' value' : ' values') + ' as ' + env.slug + '.env. Waiting edits are not included.'});
  });
  async function lock() {
    forget();
    try {
      await call('DELETE', '/v1/me/verify');
      toast({message: 'Locked. Showing a value asks for your second factor again.'});
    } catch (error) {
      setProblem(explain(error));
    }
  }
  /**
   * Stores the waiting changes except `dropped`, whose names keep what is stored, at the revision this page last saw.
   * The server writes nothing if it moved; then the names are read again and the Conflict names the waiting changes whose
   * names someone else stored since this page read them. Nothing here reads a value.
   */
  async function store(dropped: string[]) {
    const kept = Object.entries(pending).filter(([name]) => !dropped.includes(name));
    const set: Record<string, string> = {};
    const remove: string[] = [];
    for (const [name, change] of kept) {
      if (change.kind === 'set') set[name] = change.value; else remove.push(name);
    }
    const count = kept.length;
    await act(async () => {
      if (dropped.length) setPending(Object.fromEntries(kept));
      if (!count) {
        setPending({});
        toast({message: 'Nothing changed. ' + env.name + ' keeps what is stored.'});
        return;
      }
      try {
        const saved = await call<{revision: number}>('PATCH', path, {...(Object.keys(set).length && {set}), ...(remove.length && {remove})}, {'If-Match': '"' + revision + '"'});
        setRevision(saved.revision);
        setPending({});
        forget();
        toast({message: 'Stored ' + count + (count === 1 ? ' change' : ' changes') + ' in ' + env.name + '.',
          link: {label: 'See it in activity', href: hrefFor('project', project, 'activity') + '?action=values.saved&revision=' + saved.revision + '&environment=' + encodeURIComponent(env.slug)}});
        onSaved?.();
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 412) throw error;
        const now = await readNames();
        const moved = kept.map(([name]) => name).filter(name => stamps[name] !== now.stamps[name]).sort();
        forget();
        adopt(now);
        throw new Conflict(now.revision, moved);
      }
    });
  }
  const stored = values ? Object.keys(values).sort() : names;
  const list = stored && [...new Set([...stored, ...Object.keys(pending)])].sort();
  const change = (name: string, next: Pending | null) => setPending(current => {
    const {[name]: _gone, ...rest} = current;
    return next ? {...rest, [name]: next} : rest;
  });
  function edit(name: string, fresh: boolean) {
    const held = pending[name];
    setDraft(held?.kind === 'set' ? held.value : values?.[name] ?? '');
    setLabel(name);
    setEditing({name, fresh});
  }
  // Ctrl or Command with Enter opens the review. A sheet that is open handles the keys itself.
  function keys(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
    if (!canWrite || !Object.keys(pending).length || document.body.classList.contains('sheet-open')) return;
    event.preventDefault();
    setReviewing(true);
  }
  const exists = (name: string) => Boolean(list?.includes(name));
  return (
    <section className="values" aria-label={'Values in ' + env.name} onKeyDown={keys}>
      <div className="stored-head">
        <h2>{env.name}</h2>
        <span className="rowx">
          {shown.length ? <Button small onClick={forget}>Hide all</Button> : null}
          {list?.length ? <Button small disabled={busy === '*'} onClick={() => void copyAll()}>Copy all</Button> : null}
          {list?.length ? <Button small disabled={busy === '*'} onClick={() => void downloadAll()}>Download .env</Button> : null}
          {canWrite ? <Button small onClick={() => { setDraft(''); setLabel(''); setEditing({name: '', fresh: true}); }}>Add variable</Button> : null}
          {canWrite ? <Button small onClick={() => setImporting(true)}>Import .env</Button> : null}
          {values ? <Button small onClick={() => void lock()}>Lock values</Button> : null}
        </span>
      </div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {list?.length ? <p className="section-note">The .env file from Copy all and Download .env is for an env loader such as node --env-file or a dotenv library. It is not for sourcing in a shell.</p> : null}
      {list && !list.length ? <Empty title="No names in this environment yet">Names and values you add here are stored sealed, and shown only after a second-factor check.</Empty> : null}
      <div className="vwrap">
        <div>
          {list?.length ? (
            <div className="card vlist">
              {list.map(name => {
                const held = pending[name];
                if (held?.kind === 'remove') {
                  return <div key={name} className="vrow"><span className="lane-name">{name}</span><span className="secret masked">To be removed</span>
                    <span className="rowx"><State kind="miss">Removed</State><Button small variant="ghost" aria-label={'Undo the removal of ' + name} onClick={() => change(name, null)}>Undo</Button></span></div>;
                }
                const visible = shown.includes(name) && (held?.kind === 'set' || values !== null);
                const text = held?.kind === 'set' ? held.value : values?.[name];
                return <SecretValue key={name} lane={name} mode={visible && held ? 'edited' : visible ? 'revealed' : 'masked'} value={visible ? text : undefined} busy={busy === name}
                  onReveal={() => reveal(name)} onHide={() => setShown(items => items.filter(item => item !== name))} onUndo={() => change(name, null)}
                  onEdit={canWrite ? () => edit(name, false) : undefined} onRemove={canWrite && !held ? () => change(name, {kind: 'remove'}) : undefined} />;
              })}
            </div>
          ) : null}
        </div>
        {canWrite ? <PendingRail where={env.name} pending={pending} onUndo={name => change(name, null)} onDiscard={() => setPending({})} onReview={() => setReviewing(true)} /> : null}
      </div>
      <SheetForm open={editing !== null} title={editing?.fresh ? 'Add a variable' : 'Edit ' + (editing?.name ?? '')} submit="Keep this edit" busy="Keeping…"
        purpose="The edit waits in this page until you store it. A multi-line value is kept as typed."
        onClose={() => setEditing(null)} onDone={() => setEditing(null)}
        run={async () => {
          const name = editing?.fresh ? label.trim() : editing?.name ?? '';
          if (!nameShape.test(name)) throw new ApiError(400, 'name', 'Use a name that starts with a letter or underscore, then letters, digits, underscore, dot or hyphen, up to 128 characters.');
          if (editing?.fresh && exists(name) && pending[name]?.kind !== 'set') throw new ApiError(400, 'name', 'That name is in this environment already. Edit it instead.');
          if (draft.length > maxValueLength || draft.includes('\0')) throw new ApiError(400, 'value', 'A value is at most ' + maxValueLength + ' characters, without a NUL character.');
          change(name, {kind: 'set', value: draft, added: editing?.fresh === true || (pending[name]?.kind === 'set' && (pending[name] as {added: boolean}).added)});
          setShown(items => items.includes(name) ? items : [...items, name]);
        }}>
        {editing?.fresh ? <Field label="Name" name="name" required autoComplete="off" spellCheck={false} value={label} onChange={event => setLabel(event.target.value)} /> : null}
        <Area label="Value" name="value" autoComplete="off" spellCheck={false} value={draft} onChange={event => setDraft(event.target.value)}
          hint={editing && !editing.fresh && !values ? 'The current value stays hidden; what you type replaces it.' : undefined} />
      </SheetForm>
      <ImportSheet open={importing} stored={stored ?? []} onClose={() => setImporting(false)}
        onAdd={entries => setPending(current => {
          const next = {...current};
          for (const [name, value] of entries) next[name] = {kind: 'set', value, added: !stored?.includes(name) || (current[name]?.kind === 'set' && (current[name] as {added: boolean}).added)};
          return next;
        })} />
      <LeaveGuard count={Object.keys(pending).length} where={env.name} />
      <ReviewSheet open={reviewing} project={project} where={env.name} targets={env.targets} pending={pending} onClose={() => setReviewing(false)} store={store} />
      <UseFromJob project={project} slug={env.slug} targets={env.targets} />
      {!list && !problem ? <p className="muted" role="status">Loading…</p> : null}
    </section>
  );
}
