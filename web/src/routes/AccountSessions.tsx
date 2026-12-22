import {useState} from 'react';
import {explain, when} from '../api';
import {Button} from '../components/Button';
import {Notice} from '../components/Form';
import {Glyph} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {SessionItem} from '../types';

/** A browser's own description can be long, and only its start tells devices apart. */
const device = (label: string | null): string => !label ? 'Unknown device' : label.length > 60 ? label.slice(0, 60) + '…' : label;

/** Where you are signed in: each session with its device and address, and a way to end it. */
export function Sessions({items, reload, left}: {items: readonly SessionItem[]; reload: () => void; left: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const others = items.filter(item => !item.current).length;
  async function run(task: () => Promise<void>) {
    setError(null);
    try {
      await task();
    } catch (failure) {
      setError(explain(failure));
    }
  }
  return (
    <section className="card" aria-labelledby="account-sessions">
      <h2 id="account-sessions">Where you are signed in</h2>
      <div className="body">
        <ul className="arows">
          {items.map(item => (
            <li key={item.id}>
              <span className="who2">
                <b>{device(item.label)}{item.current ? <span className="tag restricted"><Glyph kind="stored" />This device</span> : null}</b>
                <small>{(item.address || 'unknown address') + ' · last active ' + when(item.seenAt)}</small>
              </span>
              <Button small aria-label={item.current ? 'Sign out here, on this device' : 'Sign out the session last active ' + when(item.seenAt)}
                onClick={() => run(async () => {
                  await call('DELETE', '/v1/me/sessions/' + encodeURIComponent(item.id));
                  if (item.current) left();
                  else { reload(); toast({message: 'That device is signed out.'}); }
                })}>{item.current ? 'Sign out here' : 'Sign out'}</Button>
            </li>
          ))}
        </ul>
        {others > 0 ? <Button onClick={() => run(async () => {
          const done = await call<{ended: number}>('DELETE', '/v1/me/sessions');
          reload();
          toast({message: done.ended + (done.ended === 1 ? ' other device is' : ' other devices are') + ' signed out.'});
        })}>Sign out all other devices</Button> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
      </div>
    </section>
  );
}
