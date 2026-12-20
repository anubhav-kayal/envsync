import {useState} from 'react';
import {ApiError, when} from '../api';
import {Button} from '../components/Button';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {RecoveryCodes} from '../components/RecoveryCodes';
import {Sheet} from '../components/Sheet';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {Passkey} from '../types';
import {proofFor, useReauth} from './Reauth';

/**
 * Passkeys on the account page: the ones the person keeps, adding one (the browser asks for a fingerprint, face, PIN or
 * key) and removing one. Adding or removing is a protected action, so a person with a second factor checks it first. The
 * first second factor of any kind brings recovery codes, shown once.
 */
export function Passkeys({items, limit, onChange}: {items: Passkey[]; limit: number; onChange: () => void}) {
  const {call, passkeys} = useServices();
  const ask = useReauth();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const full = items.length >= limit;

  /** Makes the passkey: the server's options, the browser's ceremony, then the server keeps the public half. */
  async function add(label: string) {
    const options = await call<Record<string, unknown>>('POST', '/v1/me/factors/passkeys/options');
    const credential = await passkeys.create(options);
    const done = await call<{recovery?: string[]}>('POST', '/v1/me/factors/passkeys', {credential, ...(label.trim() ? {name: label.trim()} : {})});
    onChange();
    if (done.recovery) setCodes(done.recovery);
    else toast({message: 'Passkey added.'});
  }
  /** Runs a protected action, and when the server wants proof first asks in place and repeats it. */
  async function protectedly(task: () => Promise<void>, close: () => void) {
    try {
      await task();
    } catch (failure) {
      const proof = proofFor(failure);
      if (!proof) throw failure;
      close();
      ask(task, proof);
    }
  }
  const closeAdd = () => { setAdding(false); setName(''); };
  return (
    <>
      <ul className="arows" aria-label="Passkeys">
        {items.map(item => (
          <li key={item.id}>
            <span className="who2"><b>{item.name}</b>
              <small>{'Added ' + when(item.createdAt).slice(0, 10) + (item.lastUsedAt ? '. Last used ' + when(item.lastUsedAt).slice(0, 10) : '. Not used yet') + (item.backedUp ? '. Synced between your devices' : '')}</small></span>
            <span className="row-actions">
              <State kind="ok">On</State>
              <Button small variant="danger" onClick={() => setRemoving(item)}>Remove</Button>
            </span>
          </li>
        ))}
        <li>
          <span className="who2"><b>{items.length ? 'Add another passkey' : 'Passkey'}</b>
            <small>{passkeys.supported ? 'Confirm with a fingerprint, face, PIN or security key, asked for after your password.' : 'This browser cannot use passkeys.'}</small></span>
          <span className="row-actions">
            {!items.length ? <State kind="unk">Off</State> : null}
            {passkeys.supported ? <Button small disabled={full} onClick={() => setAdding(true)}>{full ? 'Limit reached' : 'Add a passkey'}</Button> : null}
          </span>
        </li>
      </ul>
      <SheetForm open={adding} title="Add a passkey" purpose="Your browser will ask you to confirm with a fingerprint, face, PIN or security key." submit="Continue" busy="Waiting for your device…"
        onClose={closeAdd} onDone={closeAdd}
        run={() => protectedly(() => add(name), closeAdd)}>
        <Field label="Name (optional)" name="passkey-name" maxLength={60} autoComplete="off" value={name} onChange={event => setName(event.target.value)} hint="Something that tells your passkeys apart, such as Work laptop." />
        <Notice kind="info">Keep another way in, such as your recovery codes, in case you lose this device.</Notice>
      </SheetForm>
      <SheetForm open={removing !== null} danger title={removing ? 'Remove ' + removing.name : 'Remove passkey'} purpose="This device or key will no longer work for the second step."
        submit="Remove passkey" busy="Removing…" onClose={() => setRemoving(null)} onDone={() => setRemoving(null)}
        run={() => protectedly(async () => {
          if (!removing) throw new ApiError(400, 'passkey', 'Choose a passkey to remove.');
          await call('DELETE', '/v1/me/factors/passkeys/' + encodeURIComponent(removing.id));
          onChange();
          toast({message: 'Passkey removed.'});
        }, () => setRemoving(null))}>
        <p className="plain">You can add it again whenever you like.</p>
      </SheetForm>
      <Sheet open={codes !== null} title="Your passkey is on" purpose="Keep these recovery codes somewhere safe. They are your way in if you lose your device."
        onClose={() => setCodes(null)} footer={<Button variant="primary" onClick={() => setCodes(null)}>Done</Button>}>
        {codes ? <RecoveryCodes codes={codes} /> : null}
      </Sheet>
    </>
  );
}
