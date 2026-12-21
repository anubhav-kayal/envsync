import {useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {explain} from '../api';
import {Button, ButtonLink} from '../components/Button';
import {Field} from '../components/Field';
import {Form, Notice} from '../components/Form';
import {Showcase} from '../components/Showcase';
import {useServices} from '../services';
import {SecondStep} from './SecondStep';
import {Alternatives, Choose, LinkButton, Recover, Register} from './SignInForms';
import type {Joined} from './SignInForms';

interface Note {
  kind: 'ok' | 'error';
  text: string;
}

type Mode = 'sign-in' | 'register' | 'recover' | 'choose' | 'second';

const titles: Record<Mode, string> = {
  'sign-in': 'Sign in',
  register: 'Create your account',
  recover: 'Reset your password',
  choose: 'Choose how to continue',
  second: 'Check it is you',
};
const lines: Record<Mode, string> = {
  'sign-in': 'Use the account your team invited.',
  register: 'It takes a minute.',
  recover: 'Enter the code your administrator gave you.',
  choose: 'One more step before you are in.',
  second: 'Enter the six-digit code from your authenticator app.',
};

/** What the provider redirect said went wrong, in words. */
const reasons: Record<string, string> = {
  unavailable: 'EnvSync could not check whether you are signed in. Try again shortly.',
  invite_only: 'Your provider signed you in, but this server only accepts invited people. Ask your administrator for an invitation or a setup code.',
};

/**
 * The signed-out entry of accounts mode: the showcase beside password sign-in, provider sign-in, registration with a
 * setup code or an invitation, and recovery. `invitation` is the code of the invitation being answered, if any, and
 * `returnTo` the page a provider sign-in should come back to.
 */
export function SignIn({reason, invitation = null, returnTo = null, offer, start, onSignedIn}: {
  reason?: string | null;
  /** Open on account creation instead of the sign-in, as the product page's Get started does. */
  start?: 'register';
  invitation?: string | null;
  returnTo?: string | null;
  /** What to show on the dark side beside the sample, such as the invitation being answered. */
  offer?: ReactNode;
  onSignedIn: (joined?: Joined) => Promise<void>;
}) {
  const {call, methods, assign} = useServices();
  const [mode, setMode] = useState<Mode>(reason === 'choose' ? 'choose' : reason === 'second-step' ? 'second' : start === 'register' ? 'register' : 'sign-in');
  const [notes, setNotes] = useState<Note[]>(reason && reasons[reason] ? [{kind: 'error', text: reasons[reason]}] : []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [started, setStarted] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    // The second step puts focus in its first code box instead, which names the step as it is announced.
    if (moved.current && mode !== 'second') heading.current?.focus();
  }, [mode]);
  function go(next: Mode, message: Note[] = []) {
    moved.current = true;
    setNotes(message);
    setMode(next);
  }
  const open = methods.signup === 'open';
  const providerHref = '/auth/login' + (returnTo ? '?return=' + encodeURIComponent(returnTo) : '');
  async function provider() {
    setStarted(null);
    try {
      const result = await call<{url?: string}>('POST', '/auth/oidc/start', {invitation, ...(returnTo ? {returnTo} : {})});
      if (typeof result?.url === 'string') assign(result.url);
    } catch (error) {
      setStarted(explain(error));
    }
  }
  return (
    <div className="split">
      <Showcase>{offer}</Showcase>
      <section className="form-side" aria-labelledby="sign-in-title">
        <div className="form">
          <h2 id="sign-in-title" tabIndex={-1} ref={heading}>{titles[mode]}</h2>
          <p>{lines[mode]}</p>
          {notes.length ? <div className="notice-slot">{notes.map(note => <Notice key={note.text} kind={note.kind}>{note.text}</Notice>)}</div> : null}
          {mode === 'sign-in' ? (
            <>
              <Form label="Sign in" busy="Signing in…" settle={() => setPassword('')} run={async () => {
                const result = await call<{second_step?: boolean}>('POST', '/auth/password', {email: email.trim(), password});
                if (result?.second_step) go('second');
                else await onSignedIn();
              }}>
                <Field label="Email address" name="email" type="email" required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
                <Field label="Password" name="password" type="password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
              </Form>
              {methods.oidc ? <><div className="or">or</div>{invitation
                ? <Button wide onClick={provider}>Sign in with your provider</Button>
                : <ButtonLink wide href={providerHref}>Sign in with your provider</ButtonLink>}</> : null}
              {started ? <Notice kind="error">{started}</Notice> : null}
              <Alternatives>
                <LinkButton onClick={() => go('register')}>{invitation ? 'Create an account with this invitation' : open ? 'Create an account' : 'I have a setup code'}</LinkButton>
                <LinkButton onClick={() => go('recover')}>I forgot my password</LinkButton>
              </Alternatives>
            </>
          ) : mode === 'register' ? (
            <Register invitation={invitation} onDone={onSignedIn} onBack={() => go('sign-in')} />
          ) : mode === 'recover' ? (
            <Recover onDone={() => go('sign-in', [{kind: 'ok', text: 'Your password is changed. Sign in with the new one.'}])} onBack={() => go('sign-in')} />
          ) : mode === 'second' ? (
            <SecondStep onDone={onSignedIn} onExpired={message => go('sign-in', [{kind: 'error', text: message}])} />
          ) : (
            <Choose onDone={onSignedIn} onSecond={() => go('second')} onExpired={message => go('sign-in', [{kind: 'error', text: message}])} />
          )}
        </div>
      </section>
    </div>
  );
}
