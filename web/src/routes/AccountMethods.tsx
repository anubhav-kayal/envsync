import {useState} from 'react';
import {explain, when} from '../api';
import {Button} from '../components/Button';
import {Field} from '../components/Field';
import {Form, Notice} from '../components/Form';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {Me} from '../types';
import {needsRecent, useReauth} from './Reauth';

const host = (issuer: string): string => {
  try {
    return new URL(issuer).host;
  } catch {
    return String(issuer);
  }
};

/** Adding a first password, or changing the one you have. Both need a recent sign-in, which is asked for in place. */
function PasswordForm({account, reload}: {account: Me; reload: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const ask = useReauth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const clear = () => { setCurrent(''); setNext(''); };
  const handle = (run: () => Promise<void>) => (error: unknown) => needsRecent(error) ? (ask(run), true) : false;
  if (!account.hasPassword && (!account.email || !account.emailVerified)) {
    return <Notice kind="info">{account.email
      ? 'Your provider has not verified ' + account.email + ', so it cannot be your sign-in address. A password needs a verified email.'
      : 'Your account has no email address, so a password cannot be added.'}</Notice>;
  }
  const run = async () => {
    if (account.hasPassword) {
      const done = await call<{ended?: number} | null>('PUT', '/v1/me/password', {current, password: next});
      toast({message: 'Your password is changed' + (done?.ended ? '. ' + done.ended + ' other ' + (done.ended === 1 ? 'device was' : 'devices were') + ' signed out.' : '.')});
    } else {
      await call('POST', '/v1/me/password', {password: next});
      toast({message: 'Your password is added. Sign in with ' + account.email + ' and that password next time.'});
    }
    clear();
    reload();
  };
  return (
    <Form label={account.hasPassword ? 'Change password' : 'Add password'} busy="Saving…" run={run} settle={ok => { if (!ok) clear(); }} handle={handle(run)}>
      {account.hasPassword
        ? <Field label="Current password" name="current" type="password" required autoComplete="current-password" value={current} onChange={event => setCurrent(event.target.value)} />
        : <p className="plain">You will sign in with <strong>{account.email}</strong> and this password, as well as with your provider.</p>}
      <Field label="New password" name="password" type="password" required autoComplete="new-password" value={next} onChange={event => setNext(event.target.value)} hint="At least 12 characters. Your other devices are signed out." />
    </Form>
  );
}

/** The ways to sign in: a password, linked providers (the only way in cannot be removed), and adding a provider. */
export function Methods({account, reload}: {account: Me; reload: () => void}) {
  const {call, methods, assign} = useServices();
  const toast = useToast();
  const ask = useReauth();
  const [error, setError] = useState<string | null>(null);
  const alone = !account.hasPassword && account.identities.length < 2;
  async function guard(task: () => Promise<void>) {
    setError(null);
    try {
      await task();
    } catch (failure) {
      if (needsRecent(failure)) ask(task);
      else setError(explain(failure));
    }
  }
  return (
    <section className="card" aria-labelledby="account-methods">
      <h3 id="account-methods">Ways to sign in</h3>
      <div className="body">
        <ul className="arows">
          <li><span className="who2"><b>Password</b></span><State kind={account.hasPassword ? 'ok' : 'unk'}>{account.hasPassword ? 'Set' : 'Not set'}</State></li>
          {account.identities.map(identity => (
            <li key={identity.id}>
              <span className="who2"><b>Provider <code className="code-host">{host(identity.issuer)}</code></b><small>{'added ' + when(identity.createdAt)}</small></span>
              {alone
                ? <span className="muted">Your only way to sign in</span>
                : <Button small aria-label={'Remove the provider sign-in at ' + host(identity.issuer)} onClick={() => guard(async () => {
                  await call('DELETE', '/v1/me/identities/' + encodeURIComponent(identity.id));
                  reload();
                  toast({message: 'The provider sign-in is removed.'});
                })}>Remove</Button>}
            </li>
          ))}
        </ul>
        <h4 className="part-title">{account.hasPassword ? 'Change password' : 'Add a password'}</h4>
        <PasswordForm account={account} reload={reload} />
        {methods.oidc ? <div className="stack-form">
          <h4 className="part-title">Add a provider sign-in</h4>
          <Button onClick={() => guard(async () => {
            const started = await call<{url?: string}>('POST', '/v1/me/identities/link', {});
            if (typeof started?.url === 'string' && started.url.startsWith('http')) assign(started.url);
          })}>Add a provider sign-in</Button>
        </div> : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
      </div>
    </section>
  );
}
