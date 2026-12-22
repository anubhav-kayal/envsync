import {useCallback, useEffect, useState} from 'react';
import {explain, when} from '../api';
import {Button} from '../components/Button';
import {ConfirmSheet} from '../components/ConfirmSheet';
import {Choices, Field} from '../components/Field';
import {Notice} from '../components/Form';
import {KeyOnce} from '../components/KeyOnce';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {AccessKey} from '../types';
import {useAct} from './useAct';

const states: Record<AccessKey['state'], [StateKind, string]> = {active: ['ok', 'Active'], expired: ['unk', 'Expired'], revoked: ['miss', 'Revoked']};

/** What each permission lets a key do, in the words a person chooses it by. */
export const permissionOptions = [
  {value: 'reports:read', label: 'Read reports and policy'},
  {value: 'reports:write', label: 'Publish reports'},
  {value: 'policy:write', label: 'Edit policy and read the project\'s activity'},
  {value: 'values:read', label: 'Read stored values', note: 'Takes effect when stored values are turned on.'},
  {value: 'values:write', label: 'Write stored values', note: 'Takes effect when stored values are turned on.'},
  {value: 'handoffs:write', label: 'Make handoffs', note: 'For a personal key. envsync handoff create uses it.'},
];
const wordsOf = (permissions: readonly string[]) => permissions.map(name => permissionOptions.find(option => option.value === name)?.label ?? name).join(', ');
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

/**
 * Access keys of one kind: a person's own (`project` absent) or a project's service keys. Making one asks for a recent
 * sign-in, then shows the key once; the list keeps only a hint of each.
 */
export function Keys({project, title, purpose}: {project?: string; title: string; purpose: string}) {
  const {call} = useServices();
  const toast = useToast();
  const act = useAct();
  const base = project ? '/v1/projects/' + encodeURIComponent(project) + '/keys' : '/v1/me/keys';
  const [items, setItems] = useState<AccessKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>(['reports:read']);
  const [expires, setExpires] = useState('');
  const [revoking, setRevoking] = useState<AccessKey | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await call<{items: AccessKey[]}>('GET', base)).items);
      setError(null);
    } catch (failure) {
      setError(explain(failure));
    }
  }, [call, base]);
  useEffect(() => { void load(); }, [load]);

  const label = title.toLowerCase();
  return (
    <section className="card" aria-label={title}>
      <h3>{title}</h3>
      <div className="body">
        <p className="plain">{purpose}</p>
        {shown ? <KeyOnce label="Access key" value={shown} onDone={() => setShown(null)} /> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div><Button variant="primary" onClick={() => { setName(''); setChosen(['reports:read']); setExpires(''); setMaking(true); }}>Make a key</Button></div>
        {items && items.length ? (
          <ul className="arows">
            {items.map(item => {
              const [kind, word] = states[item.state] ?? states.revoked;
              return (
                <li key={item.id}>
                  <span className="who2">
                    <b>{item.name}<span className="mono">{item.hint}…</span></b>
                    <small>{wordsOf(item.permissions)}</small>
                    <small>{item.expiresAt ? 'Expires ' + when(item.expiresAt) : 'No expiry'} · {item.lastUsedAt ? 'last used ' + when(item.lastUsedAt) : 'never used'}</small>
                  </span>
                  <State kind={kind}>{word}</State>
                  {item.state === 'active' ? <Button small variant="danger" aria-label={'Revoke the key ' + item.name} onClick={() => setRevoking(item)}>Revoke</Button> : null}
                </li>
              );
            })}
          </ul>
        ) : items ? <p className="plain">No {label} yet.</p> : error ? null : <p role="status" className="muted">Loading…</p>}
      </div>
      <SheetForm open={making} title={'Make a ' + (project ? 'service' : 'personal') + ' key'} purpose="The key is shown once, when you make it. EnvSync keeps only a digest of it." submit="Make key" busy="Making…"
        onClose={() => setMaking(false)} onDone={() => setMaking(false)}
        run={() => act(async () => {
          const made = await call<AccessKey>('POST', base, {name: name.trim(), permissions: chosen, ...(expires ? {expiresAt: expires} : {})});
          setShown(made.key ?? null);
          await load();
          toast({message: 'The key is made. Copy it now.'});
        })}>
        <Field label="Name" name="name" maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} hint="What it is used for, such as the pipeline that publishes." />
        <Choices legend="What it may do" options={project ? permissionOptions.filter(option => option.value !== 'handoffs:write') : permissionOptions} chosen={chosen} onChange={setChosen}
          hint={project ? 'A service key reaches this project only.' : 'A personal key never reaches more than you do, whatever you choose here.'} />
        <Field label="Expires on" name="expires" type="date" min={day(1)} max={day(365)} value={expires} onChange={event => setExpires(event.target.value)} hint="Optional. Up to one year ahead. Leave empty for no expiry." />
      </SheetForm>
      <ConfirmSheet open={revoking !== null} name={revoking?.name ?? ''} verb="Revoke"
        consequence="Anything using this key stops working on its next request. A revoked key cannot be turned back on; make a new one instead."
        run={() => act(async () => {
          await call('DELETE', base + '/' + encodeURIComponent(revoking?.id ?? ''));
          await load();
          toast({message: 'The key ' + (revoking?.name ?? '') + ' is revoked.'});
        })}
        onClose={() => setRevoking(null)} onDone={() => setRevoking(null)} />
    </section>
  );
}
