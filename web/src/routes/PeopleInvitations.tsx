import {useCallback, useEffect, useState} from 'react';
import {explain, roleName, when} from '../api';
import {Empty} from '../components/Empty';
import {Button} from '../components/Button';
import {Field, Select} from '../components/Field';
import {Notice} from '../components/Form';
import {KeyOnce} from '../components/KeyOnce';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {Invitation, Organization, Workspace} from '../types';

const states: Record<Invitation['status'], [StateKind, string]> = {
  open: ['ok', 'Open'],
  used: ['stored', 'Used up'],
  expired: ['unk', 'Expired'],
  revoked: ['miss', 'Revoked'],
};
const lifetimes = [{value: '24', label: 'One day'}, {value: '168', label: 'One week'}, {value: '720', label: 'One month'}];
const workspaceRoles = ['viewer', 'consumer', 'maintainer'].map(value => ({value, label: roleName(value)}));

/** The invitations of an organization: make one (its link is shown once), see the latest ones, revoke an open one. */
export function Invitations({org}: {org: Organization}) {
  const {call} = useServices();
  const toast = useToast();
  const [items, setItems] = useState<Invitation[] | null>(null);
  const [spaces, setSpaces] = useState<Workspace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [role, setRole] = useState('member');
  const [uses, setUses] = useState('1');
  const [hours, setHours] = useState('168');
  const [space, setSpace] = useState('');
  const [place, setPlace] = useState('viewer');
  const base = '/v1/organizations/' + encodeURIComponent(org.id);

  const load = useCallback(async () => {
    try {
      const [workspaces, invitations] = await Promise.all([
        call<{items: Workspace[]}>('GET', base + '/workspaces'), call<{items: Invitation[]}>('GET', base + '/invitations')]);
      setSpaces(workspaces.items);
      setItems(invitations.items);
    } catch (failure) {
      setError(explain(failure));
    }
  }, [call, base]);
  useEffect(() => { void load(); }, [load]);

  const names = new Map(spaces.map(item => [item.id, item.name]));
  async function revoke(item: Invitation) {
    setError(null);
    try {
      await call('DELETE', base + '/invitations/' + encodeURIComponent(item.id));
      await load();
      toast({message: 'The invitation is revoked.'});
    } catch (failure) {
      setError(explain(failure));
    }
  }

  return (
    <section className="card" aria-labelledby="people-invitations">
      <h3 id="people-invitations">Invitations</h3>
      <div className="body">
        {link ? <KeyOnce label="Invitation link" value={link} onDone={() => setLink(null)} /> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div><Button variant="primary" onClick={() => setMaking(true)}>Make invitation</Button></div>
        {items && items.length ? (
          <ul className="arows">
            {items.map(item => {
              const [kind, word] = states[item.status] ?? states.revoked;
              const target = item.workspaceId ? (names.get(item.workspaceId) ?? 'a workspace') + ' as ' + item.workspaceRole : 'no workspace';
              return (
                <li key={item.id}>
                  <span className="who2">
                    <b>{item.role === 'administrator' ? 'Administrator' : 'Member'} · {target}</b>
                    <small>{item.uses} of {item.maxUses} used · until {when(item.expiresAt)}{item.createdByName ? ' · made by ' + item.createdByName : ''}</small>
                  </span>
                  <State kind={kind}>{word}</State>
                  {item.status === 'open' ? <Button small variant="danger" aria-label={'Revoke the invitation made ' + when(item.createdAt)} onClick={() => void revoke(item)}>Revoke</Button> : null}
                </li>
              );
            })}
          </ul>
        ) : items ? <Empty title="No invitations yet">Make an invitation to bring someone in with a link.</Empty> : error ? null : <p role="status" className="muted">Loading…</p>}
      </div>
      <SheetForm open={making} title="Make an invitation" purpose="Anyone with the link can join, until it is used up, expires or you revoke it." submit="Make invitation" busy="Making…"
        onClose={() => setMaking(false)} onDone={() => setMaking(false)}
        run={async () => {
          const workspaceId = role === 'member' ? space : '';
          const made = await call<Invitation>('POST', base + '/invitations', {role, maxUses: Number(uses), expiresInHours: Number(hours),
            ...(workspaceId ? {workspaceId, workspaceRole: place} : {})});
          // The link is shown only here: the server keeps just a digest of the code.
          setLink(made.link ?? null);
          await load();
          toast({message: 'The invitation is made. Copy the link now.'});
        }}>
        <Select label="Joins as" name="role" value={role} onChange={event => setRole(event.target.value)}
          options={[{value: 'member', label: 'Member'}, ...(org.role === 'owner' ? [{value: 'administrator', label: 'Administrator'}] : [])]} />
        <Field label="People who may use it" name="uses" type="number" min={1} max={100} inputMode="numeric" value={uses} onChange={event => setUses(event.target.value)} />
        <Select label="Valid for" name="hours" value={hours} onChange={event => setHours(event.target.value)} options={lifetimes} />
        {role === 'member' ? <>
          <Select label="Workspace" name="workspace" value={space} onChange={event => setSpace(event.target.value)} options={[{value: '', label: 'None'}, ...spaces.map(item => ({value: item.id, label: item.name}))]} />
          {space ? <Select label="Role in the workspace" name="workspaceRole" value={place} onChange={event => setPlace(event.target.value)} options={workspaceRoles} /> : null}
        </> : null}
      </SheetForm>
    </section>
  );
}
