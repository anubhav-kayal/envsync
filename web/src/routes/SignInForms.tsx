import {useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {ApiError, explain} from '../api';
import {Field} from '../components/Field';
import {Form, Notice} from '../components/Form';
import {useServices} from '../services';

export interface Joined {
  address?: string;
  name?: string;
  /** Recovery codes still unspent after signing in with one, so the person can be told. */
  recoveryLeft?: number;
}

/** The ways to leave a form for another one: small links under it. */
export function Alternatives({children}: {children: ReactNode}) {
  return <p className="alt">{children}</p>;
}

export function LinkButton({onClick, children}: {onClick: () => void; children: ReactNode}) {
  return <button type="button" className="link" onClick={onClick}>{children}</button>;
}

/** Creating an account: with a setup code, an invitation, or neither where sign-up is open. */
export function Register({invitation, onDone, onBack}: {invitation: string | null; onDone: (joined?: Joined) => Promise<void>; onBack: () => void}) {
  const {call, methods} = useServices();
  const open = methods.signup === 'open';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <>
      <Form label="Create account" busy="Creating…" settle={() => setPassword('')} run={async () => {
        const given = code.trim();
        const made = await call<{organization?: Joined}>('POST', '/auth/register', {
          name: name.trim(), email: email.trim(), password,
          ...(invitation ? {invitation} : given ? {code: given} : {}),
        });
        await onDone(made?.organization);
      }}>
        <Field label="Name" name="name" autoComplete="name" value={name} onChange={event => setName(event.target.value)} hint="Optional. Shown to your teammates." />
        <Field label="Email address" name="email" type="email" required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
        <Field label="Password" name="password" type="password" required autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} hint="At least 12 characters." />
        {invitation ? null : (
          <Field label={open ? 'Setup code (optional)' : 'Setup code'} name="code" required={!open} autoComplete="off" spellCheck={false} value={code}
            onChange={event => setCode(event.target.value)} hint={open ? 'Leave it empty unless your administrator gave you one.' : 'Your administrator gives you this code.'} />
        )}
      </Form>
      <Alternatives><LinkButton onClick={onBack}>I already have an account</LinkButton></Alternatives>
    </>
  );
}

/** Setting a new password with a recovery code an administrator made. */
export function Recover({onDone, onBack}: {onDone: () => void; onBack: () => void}) {
  const {call} = useServices();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  return (
    <>
      <Form label="Set new password" busy="Saving…" settle={() => setPassword('')} run={async () => {
        await call('POST', '/auth/recover', {code: code.trim(), password});
        onDone();
      }}>
        <Field label="Recovery code" name="code" required autoComplete="off" spellCheck={false} value={code} onChange={event => setCode(event.target.value)} hint="Your administrator creates this code for you." />
        <Field label="New password" name="password" type="password" required autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} hint="At least 12 characters." />
      </Form>
      <Alternatives><LinkButton onClick={onBack}>Back to sign in</LinkButton></Alternatives>
    </>
  );
}

interface Waiting {
  email?: string | null;
  name?: string | null;
  verified?: boolean;
}

/** The provider's address is already held by another account: link it by password, or keep it separate. */
export function Choose({onDone, onExpired, onSecond}: {onDone: () => Promise<void>; onExpired: (message: string) => void; onSecond: () => void}) {
  const {call} = useServices();
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    let current = true;
    call<Waiting>('GET', '/v1/auth/oidc/pending').then(found => {
      if (!current) return;
      setWaiting(found);
      setEmail(found.email ?? '');
    }, error => {
      if (current) onExpired(error instanceof ApiError && error.status === 404 ? 'That provider sign-in has expired. Sign in again.' : explain(error));
    });
    return () => { current = false; };
    // The pending choice is read once, when the step opens.
  }, []);
  if (!waiting) return <p className="plain" role="status">Loading…</p>;
  const who = [waiting.name, waiting.email].filter(Boolean).join(' · ');
  return (
    <>
      <Notice kind="info">{'Your provider signed you in' + (who ? ' as ' + who : '') + (waiting.verified ? '' : ' (address not verified)')
        + ', but an EnvSync account already uses that address. Nothing is linked until you choose.'}</Notice>
      <h3>Link it to the account I already have</h3>
      <Form label="Link and sign in" busy="Linking…" settle={() => setPassword('')} run={async () => {
        const result = await call<{second_step?: boolean}>('POST', '/auth/oidc/link', {email: email.trim(), password});
        if (result?.second_step) onSecond();
        else await onDone();
      }}>
        <Field label="Email address" name="email" type="email" required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
        <Field label="Password of that account" name="password" type="password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
      </Form>
      <h3>Or keep it separate</h3>
      <Form label="Continue as a separate account" busy="Creating…" run={async () => {
        const result = await call<{second_step?: boolean}>('POST', '/auth/oidc/continue', {});
        if (result?.second_step) onSecond();
        else await onDone();
      }}>
        <p className="plain">You get a new account that only this provider signs in to.</p>
      </Form>
    </>
  );
}
