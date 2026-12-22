import {useCallback, useEffect, useState} from 'react';
import {explain, when} from '../api';
import {Empty} from '../components/Empty';
import {Button} from '../components/Button';
import {Area, Choices, Select} from '../components/Field';
import {Notice} from '../components/Form';
import {KeyOnce} from '../components/KeyOnce';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import {handoffLink, maxHandoffBytes, sealHandoff} from '../../../src/envelope.mjs';

interface HandoffItem {
  id: string;
  state: 'ready' | 'opened' | 'expired' | 'withdrawn';
  expiresAt: string;
  singleOpen: boolean;
  createdAt: string;
}

const states: Record<HandoffItem['state'], [StateKind, string]> = {ready: ['ok', 'Ready'], opened: ['stored', 'Opened'], expired: ['unk', 'Expired'], withdrawn: ['miss', 'Withdrawn']};
const lifetimes = [{value: '300', label: '5 minutes'}, {value: '3600', label: '1 hour'}, {value: '21600', label: '6 hours'}, {value: '86400', label: '24 hours'}];

/**
 * Handoffs the signed-in person made, and the sheet that makes one. The text is sealed here, in the browser, with a fresh key;
 * only the sealed form is sent, and the key exists in the link that is shown once. The sheet says who can open the link and when it disappears.
 */
export function Handoffs() {
  const {call} = useServices();
  const toast = useToast();
  const [items, setItems] = useState<HandoffItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [text, setText] = useState('');
  const [lifetime, setLifetime] = useState('3600');
  const [once, setOnce] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<HandoffItem | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await call<{items: HandoffItem[]}>('GET', '/v1/me/handoffs')).items);
      setError(null);
    } catch (failure) {
      setError(explain(failure));
    }
  }, [call]);
  useEffect(() => { void load(); }, [load]);

  const words = lifetimes.find(option => option.value === lifetime)?.label ?? '';
  return (
    <section className="card" aria-label="Handoffs">
      <h2>Handoffs</h2>
      <div className="body">
        <p className="plain">Share a short text, such as one secret, through a link that ends. It is sealed in your browser, so EnvSync cannot read it, and the key is in the link after the # sign.</p>
        {shown ? <KeyOnce label="Handoff link" value={shown} onDone={() => setShown(null)} /> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div><Button variant="primary" onClick={() => { setText(''); setLifetime('3600'); setOnce(false); setMaking(true); }}>Share a handoff</Button></div>
        {items && items.length ? (
          <ul className="arows">
            {items.map(item => {
              const [kind, word] = states[item.state] ?? states.withdrawn;
              return (
                <li key={item.id}>
                  <span className="who2">
                    <b>{item.singleOpen ? 'Opens once' : 'Opens until it ends'}</b>
                    <small>{item.state === 'ready' ? 'Ends ' : 'Ended '}{when(item.expiresAt)} · made {when(item.createdAt)}</small>
                  </span>
                  <State kind={kind}>{word}</State>
                  {item.state === 'ready' ? <Button small variant="danger" aria-label={'Withdraw the handoff made ' + when(item.createdAt)} onClick={() => setWithdrawing(item)}>Withdraw</Button> : null}
                </li>
              );
            })}
          </ul>
        ) : items ? <Empty title="No handoffs yet">A handoff is a link that opens a set of values once. Make one with Share a handoff.</Empty> : error ? null : <p role="status" className="muted">Loading…</p>}
      </div>
      <SheetForm open={making} title="Share a handoff" submit="Make link" busy="Sealing…"
        purpose={'Anyone who has the link can read this' + (once ? ', once' : ', as often as they like') + '. EnvSync erases it in ' + words + ' from now.'}
        onClose={() => setMaking(false)} onDone={() => setMaking(false)}
        run={async () => {
          if (!text.trim()) throw new Error('Write the text to share.');
          if (new TextEncoder().encode(text).length > maxHandoffBytes) throw new Error('A handoff holds at most 32 KiB.');
          const sealed = await sealHandoff(text);
          const made = await call<{token: string}>('POST', '/v1/handoffs', {payload: sealed.payload, lifetime: Number(lifetime), singleOpen: once});
          setShown(handoffLink(window.location.origin, made.token, sealed.key));
          setText('');
          await load();
          toast({message: 'The link is made. Copy it now.'});
        }}>
        <Area label="Text to share" name="text" rows={5} autoComplete="off" spellCheck={false} value={text} onChange={event => setText(event.target.value)} hint="Up to 32 KiB. It is sealed here before it is sent." />
        <Select label="How long it lasts" name="lifetime" options={lifetimes} value={lifetime} onChange={event => setLifetime(event.target.value)} hint="From 5 minutes to 24 hours." />
        <Choices legend="Who can open it" options={[{value: 'once', label: 'Open once', note: 'The first person to open it uses it up.'}]} chosen={once ? ['once'] : []} onChange={next => setOnce(next.includes('once'))} />
      </SheetForm>
      <SheetForm open={withdrawing !== null} danger title="Withdraw this handoff" submit="Withdraw handoff" busy="Withdrawing…"
        purpose="The link stops working at once and EnvSync erases the sealed text. It cannot be turned back on; make a new handoff instead."
        run={async () => {
          await call('DELETE', '/v1/me/handoffs/' + encodeURIComponent(withdrawing?.id ?? ''));
          await load();
          toast({message: 'The handoff is withdrawn.'});
        }}
        onClose={() => setWithdrawing(null)} onDone={() => setWithdrawing(null)}>
        <p className="plain">Withdraw the handoff{withdrawing ? ' made ' + when(withdrawing.createdAt) : ''}?</p>
      </SheetForm>
    </section>
  );
}
