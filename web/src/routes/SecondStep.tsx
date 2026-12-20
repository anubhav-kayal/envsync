import {useState} from 'react';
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
  const {call} = useServices();
  const [recovery, setRecovery] = useState(false);
  const [digits, setDigits] = useState('');
  const [typed, setTyped] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(body: {code: string} | {recovery: string}) {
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
  return (
    <>
      {recovery ? (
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
      <Alternatives>
        <LinkButton onClick={() => { setRecovery(!recovery); setError(null); setDigits(''); setTyped(''); }}>
          {recovery ? 'Use my authenticator app instead' : 'I lost my authenticator: use a recovery code'}
        </LinkButton>
      </Alternatives>
    </>
  );
}
