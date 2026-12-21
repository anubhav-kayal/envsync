import {useEffect, useState} from 'react';
import {ApiError, explain} from '../api';
import {Button} from '../components/Button';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {Otp} from '../components/Otp';
import {useServices} from '../services';
import {Alternatives, LinkButton} from './SignInForms';
import type {Joined} from './SignInForms';

/** What the server says after a good second step: the organization the sign-in joined, and how many recovery codes are left. */
interface Done {
  organization?: Joined;
  recovery?: {left: number; low: boolean};
}

/**
 * The second step of signing in, for a person with an authenticator: the six digits from the app, or one recovery
 * code. The code is never kept after an attempt. When the waiting sign-in has ended (ten minutes, or five wrong codes)
 * the person starts again from the password.
 */
export function SecondStep({onDone, onExpired}: {onDone: (joined?: Joined) => Promise<void>; onExpired: (message: string) => void}) {
  const {call, passkeys} = useServices();
  // Until the server says what this sign-in offers, assume the authenticator app, which is what everyone had before passkeys.
  const [methods, setMethods] = useState<string[]>(['authenticator', 'recovery']);
  const [recovery, setRecovery] = useState(false);
  const [digits, setDigits] = useState('');
  const [typed, setTyped] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    call<{methods: string[]}>('GET', '/v1/auth/second').then(found => { if (current && Array.isArray(found?.methods)) setMethods(found.methods); }, () => {});
    return () => { current = false; };
  }, [call]);
  const authenticator = methods.includes('authenticator');
  const passkey = methods.includes('passkey');
  async function send(body: {code: string} | {recovery: string} | {passkey: Record<string, unknown>}) {
    if (waiting) return;
    setWaiting(true);
    setError(null);
    try {
      const done = await call<Done>('POST', '/auth/second', body);
      await onDone({...done?.organization, ...(done?.recovery ? {recoveryLeft: done.recovery.left} : {})});
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'expired') onExpired(explain(failure));
      else setError(explain(failure));
      setDigits('');
      setTyped('');
    } finally {
      setWaiting(false);
    }
  }
  /** Asks the server for a challenge, lets the browser sign it with a passkey, and sends the answer as the second step. */
  async function usePasskey() {
    if (waiting) return;
    setWaiting(true);
    setError(null);
    try {
      const options = await call<Record<string, unknown>>('POST', '/auth/second/passkey', {});
      const credential = await passkeys.get(options);
      setWaiting(false);
      await send({passkey: credential});
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'expired') onExpired(explain(failure));
      else setError(explain(failure));
      setWaiting(false);
    }
  }
  const passkeyButton = passkey && passkeys.supported
    ? <Button variant={authenticator && !recovery ? undefined : 'primary'} disabled={waiting} autoFocus={!authenticator} onClick={() => void usePasskey()}>{waiting ? 'Waiting for your passkey…' : 'Use a passkey'}</Button>
    : null;
  return (
    <>
      {passkey && !passkeys.supported ? <Notice kind="info">This browser cannot use passkeys. Use {authenticator ? 'your authenticator app or ' : ''}a recovery code instead.</Notice> : null}
      {!authenticator && !recovery ? (
        <div className="stack-form">
          {passkeyButton}
          {error ? <Notice kind="error">{error}</Notice> : null}
        </div>
      ) : recovery ? (
        <form className="stack-form" onSubmit={event => { event.preventDefault(); void send({recovery: typed.trim()}); }}>
          <Field label="Recovery code" name="recovery" required autoComplete="off" spellCheck={false} autoFocus value={typed}
            onChange={event => setTyped(event.target.value)} hint="Each recovery code works once." />
          {error ? <Notice kind="error">{error}</Notice> : null}
          <Button type="submit" variant="primary" disabled={waiting || !typed.trim()}>{waiting ? 'Checking…' : 'Use recovery code'}</Button>
        </form>
      ) : (
        <form className="stack-form" onSubmit={event => { event.preventDefault(); if (digits.length === 6) void send({code: digits}); }}>
          <Otp value={digits} onChange={setDigits} onComplete={code => void send({code})} disabled={waiting} autoFocus />
          {error ? <Notice kind="error">{error}</Notice> : null}
          <Button type="submit" variant="primary" disabled={waiting || digits.length < 6}>{waiting ? 'Checking…' : 'Verify and sign in'}</Button>
        </form>
      )}
      {(authenticator || recovery) && passkeyButton ? <div className="stack-form passkey-alt">{passkeyButton}</div> : null}
      <Alternatives>
        <LinkButton onClick={() => { setRecovery(!recovery); setError(null); setDigits(''); setTyped(''); }}>
          {recovery ? (authenticator ? 'Use my authenticator app instead' : 'Use my passkey instead') : authenticator ? 'I lost my authenticator: use a recovery code' : 'I lost my passkey: use a recovery code'}
        </LinkButton>
      </Alternatives>
    </>
  );
}
