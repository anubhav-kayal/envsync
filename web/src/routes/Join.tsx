import {useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {ApiError, explain, roleName, when} from '../api';
import {Button} from '../components/Button';
import {Notice} from '../components/Form';
import {useServices} from '../services';
import {SignIn} from './SignIn';
import type {Joined} from './SignInForms';

/** A code as invitations are made: nothing else is sent to the server. */
export const codePattern = /^join-[A-Za-z0-9-]{8,40}$/;

const unusable = 'This invitation cannot be used. It may have expired, been used up or been withdrawn. Ask for a new one.';

interface Offer {
  organization: string;
  role: string;
  workspace?: string | null;
  workspaceRole?: string | null;
  expiresAt: string;
}

type Preview = {state: 'loading'} | {state: 'error'; message: string} | {state: 'ready'; offer: Offer};

/** Asks the server what an invitation offers. Anyone may; nothing is used up. */
function usePreview(code: string): Preview {
  const {call} = useServices();
  const [preview, setPreview] = useState<Preview>({state: 'loading'});
  useEffect(() => {
    let current = true;
    setPreview({state: 'loading'});
    if (!codePattern.test(code)) {
      setPreview({state: 'error', message: unusable});
      return;
    }
    call<Offer>('POST', '/v1/invitations/preview', {code}).then(
      offer => { if (current) setPreview({state: 'ready', offer}); },
      error => { if (current) setPreview({state: 'error', message: error instanceof ApiError && error.status === 404 ? unusable : explain(error)}); });
    return () => { current = false; };
  }, [call, code]);
  return preview;
}

function Sentence({offer}: {offer: Offer}) {
  const place = offer.workspace ? ', in the workspace ' + offer.workspace + ' as ' + roleName(offer.workspaceRole ?? '').toLowerCase() : '';
  return <>
    <p className="offer-line">You are invited to join <strong>{offer.organization}</strong> as {roleName(offer.role).toLowerCase()}{place}.</p>
    <p className="offer-hint">This invitation ends {when(offer.expiresAt)}.</p>
  </>;
}

function Card({title, children}: {title: string; children: ReactNode}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <div className="offer"><h2 id="join-title" tabIndex={-1} ref={heading}>{title}</h2>{children}</div>;
}

/**
 * The page behind an invitation link. Anyone sees what it offers. A signed-in person may accept it; a signed-out visitor
 * signs in or makes an account beside it, and the sign-in keeps the invitation. `joined` runs after it was accepted.
 */
export function Join({code, signedIn, returnTo, onSignedIn, joined}: {
  code: string;
  signedIn: boolean;
  returnTo?: string | null;
  onSignedIn: (joined?: Joined) => Promise<void>;
  joined: (organization: {address: string; name: string}, now: boolean) => void;
}) {
  const {call} = useServices();
  const preview = usePreview(code);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const body = preview.state === 'loading' ? <p className="offer-hint" role="status">Loading…</p>
    : preview.state === 'error' ? <Notice kind="error">{preview.message}</Notice>
    : <Sentence offer={preview.offer} />;
  if (!signedIn) {
    const offer = <Card title="Invitation">{body}{preview.state === 'ready' ? <p className="offer-hint">Sign in or create an account to join.</p> : null}</Card>;
    return <SignIn invitation={codePattern.test(code) ? code : null} returnTo={returnTo} offer={offer} onSignedIn={onSignedIn} />;
  }
  async function accept() {
    setWaiting(true);
    setError(null);
    try {
      const result = await call<{organization: {address: string; name: string}; joined: boolean}>('POST', '/v1/invitations/accept', {code});
      joined(result.organization, result.joined);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 404 ? unusable : explain(failure));
      setWaiting(false);
    }
  }
  return (
    <section className="join-card" aria-labelledby="join-title">
      <Card title="Invitation">
        {body}
        {preview.state === 'ready' ? <Button variant="primary" disabled={waiting} onClick={accept}>Join {preview.offer.organization}</Button> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
      </Card>
    </section>
  );
}
