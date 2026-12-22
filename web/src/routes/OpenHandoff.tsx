import {useEffect, useRef, useState} from 'react';
import {ApiError, explain, when} from '../api';
import {Button} from '../components/Button';
import {Cmd} from '../components/Cmd';
import {Notice} from '../components/Form';
import {State} from '../components/State';
import type {StateKind} from '../components/states';
import {useServices} from '../services';
import {openHandoff} from '../../../src/envelope.mjs';

/** What each reason a link cannot be opened says, with the shape and word it is shown under. */
const reasons: Record<string, [StateKind, string, string]> = {
  handoff_unknown: ['miss', 'Not found', 'No handoff has this link. Check that the whole link was copied, or ask the sender for a new one.'],
  handoff_expired: ['unk', 'Expired', 'This handoff has expired and EnvSync has erased it. Ask the sender for a new one.'],
  handoff_withdrawn: ['miss', 'Withdrawn', 'The sender withdrew this handoff. Ask them for a new one if you still need it.'],
  handoff_opened: ['stored', 'Opened already', 'This handoff could be opened once, and it was opened already. If that was not you, tell the sender.'],
};

type View =
  | {step: 'checking'}
  | {step: 'ready'; expiresAt: string; singleOpen: boolean}
  | {step: 'gone'; code: string}
  | {step: 'failed'; message: string}
  | {step: 'opening'}
  | {step: 'opened'; text: string}
  | {step: 'damaged'};

/**
 * The page behind a handoff link. It looks first without using the handoff up, and opens it only when asked, so a link
 * preview cannot spend it. The key comes from the address after the # sign and is never sent: the text is unsealed here.
 */
export function OpenHandoff({token, secret}: {token: string; secret: string}) {
  const {call} = useServices();
  const [view, setView] = useState<View>({step: 'checking'});
  const heading = useRef<HTMLHeadingElement>(null);
  const settled = view.step !== 'checking' && view.step !== 'opening';
  useEffect(() => { if (settled) heading.current?.focus(); }, [settled, view.step]);

  const fail = (failure: unknown): View => failure instanceof ApiError && failure.code && Object.hasOwn(reasons, failure.code) ? {step: 'gone', code: failure.code} : {step: 'failed', message: explain(failure)};
  useEffect(() => {
    let current = true;
    call<{expiresAt: string; singleOpen: boolean}>('POST', '/v1/handoffs/status', {token}).then(
      found => { if (current) setView({step: 'ready', expiresAt: found.expiresAt, singleOpen: found.singleOpen}); },
      failure => { if (current) setView(fail(failure)); });
    return () => { current = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call, token]);

  async function open() {
    setView({step: 'opening'});
    try {
      const {payload} = await call<{payload: string}>('POST', '/v1/handoffs/open', {token});
      try {
        setView({step: 'opened', text: await openHandoff(payload, secret)});
      } catch {
        setView({step: 'damaged'});
      }
    } catch (failure) {
      setView(fail(failure));
    }
  }

  let body;
  if (view.step === 'checking' || view.step === 'opening') body = <p role="status" className="muted">{view.step === 'checking' ? 'Checking the link…' : 'Opening…'}</p>;
  else if (view.step === 'ready') {
    body = <>
      <p className="offer-line"><State kind="ok">Ready</State> Someone shared a text with you.</p>
      <p className="offer-hint">It ends {when(view.expiresAt)}. {view.singleOpen ? 'It opens once: opening it uses it up, so open it where you can copy it.' : 'You can open it again until it ends.'}</p>
      <div><Button variant="primary" onClick={() => void open()}>Open this handoff</Button></div>
    </>;
  } else if (view.step === 'gone') {
    const [kind, word, sentence] = reasons[view.code] ?? reasons.handoff_unknown!;
    body = <><p className="offer-line"><State kind={kind}>{word}</State></p><p className="offer-hint">{sentence}</p></>;
  } else if (view.step === 'failed') body = <Notice kind="error">{view.message}</Notice>;
  else if (view.step === 'damaged') {
    body = <Notice kind="error">The handoff could not be opened with this link. Check that the whole link was copied, including everything after the # sign. If it was meant to open once, it may be used up: ask the sender for a new one.</Notice>;
  } else {
    body = <>
      <p className="offer-line"><State kind="stored">Opened</State> The text is below. It is not stored on this page after you leave it.</p>
      <textarea className="input area secret" readOnly rows={6} aria-label="The shared text" value={view.text} />
      <Cmd command={view.text} prompt="" />
    </>;
  }
  return (
    <div className="offer handoff-offer">
      <h2 id="handoff-title" tabIndex={-1} ref={heading}>A handoff for you</h2>
      {body}
    </div>
  );
}
