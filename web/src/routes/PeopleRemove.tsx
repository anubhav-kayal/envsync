import {useEffect, useState} from 'react';
import {useServices} from '../services';
import {Choices} from '../components/Field';
import {SheetForm} from '../components/SheetForm';
import type {AccessKey, Member} from '../types';
import {useAct} from './useAct';

/**
 * Removing a person. The service keys they made keep working after they go, since a service key belongs to its
 * project, so the sheet lists them first and offers to revoke them in the same step (on by default).
 * `base` is the member's route.
 */
export function RemoveMember({member, label, base, onClose, onRemoved}: {member: Member; label: string; base: string; onClose: () => void; onRemoved: (revoked: number) => void}) {
  const {call} = useServices();
  const act = useAct();
  const [keys, setKeys] = useState<AccessKey[]>([]);
  const [revoke, setRevoke] = useState(true);
  useEffect(() => {
    let current = true;
    // Without the list the person can still be removed; only the offer is missing.
    call<{items: AccessKey[]}>('GET', base + '/service-keys').then(({items}) => { if (current) setKeys(items); }, () => {});
    return () => { current = false; };
  }, [call, base]);
  const taking = revoke && keys.length > 0;
  return (
    <SheetForm open danger title={'Remove ' + label} purpose="They lose access to this organization and every workspace in it." submit={'Remove ' + label} busy="Removing…"
      onClose={onClose} onDone={onClose}
      run={() => act(async () => {
        await call('DELETE', base + (taking ? '?revokeKeys=true' : ''));
        onRemoved(taking ? keys.length : 0);
      })}>
      <p className="plain">Remove {label}?</p>
      {keys.length ? (
        <>
          <p className="plain">{label} made {keys.length === 1 ? 'a service key' : keys.length + ' service keys'} that will keep working after they go:</p>
          <ul className="arows">{keys.map(key => <li key={key.id}><span className="who2"><b>{key.name}<span className="mono">{key.hint}…</span></b><small>For the project {key.project}</small></span></li>)}</ul>
          <Choices legend="Their service keys" options={[{value: 'revoke', label: keys.length === 1 ? 'Revoke this key as well' : 'Revoke these ' + keys.length + ' keys as well'}]}
            chosen={revoke ? ['revoke'] : []} onChange={next => setRevoke(next.includes('revoke'))} />
        </>
      ) : null}
    </SheetForm>
  );
}
