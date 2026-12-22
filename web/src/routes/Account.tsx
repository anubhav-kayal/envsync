import {useCallback, useEffect, useRef, useState} from 'react';
import {explain} from '../api';
import {Field} from '../components/Field';
import {Form, Notice} from '../components/Form';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {navigate} from '../router';
import {useServices} from '../services';
import type {Me, SessionItem} from '../types';
import {Factors} from './AccountFactors';
import {Methods} from './AccountMethods';
import {SecurityRecord} from './AccountSecurity';
import {Sessions} from './AccountSessions';
import {Handoffs} from './Handoffs';
import {Keys} from './Keys';
import {ReauthProvider} from './Reauth';

/** What a provider link attempt said, as it comes back in the address. */
const linkResults: Record<string, ['ok' | 'error', string]> = {
  done: ['ok', 'The provider sign-in is added to your account.'],
  taken: ['error', 'That provider sign-in already belongs to someone else, so nothing was changed.'],
  failed: ['error', 'The provider sign-in could not be added. Start again from this page.'],
};

function Profile({account, reload}: {account: Me; reload: () => void}) {
  const {call, refresh} = useServices();
  const toast = useToast();
  const [name, setName] = useState(account.name ?? '');
  return (
    <section className="card" aria-labelledby="account-you">
      <h2 id="account-you">You</h2>
      <div className="body">
        <dl className="facts">
          <dt>Email</dt>
          <dd>{account.email ?? 'None'}{account.email ? <State kind={account.emailVerified ? 'ok' : 'unk'}>{account.emailVerified ? 'Verified' : 'Not verified'}</State> : null}</dd>
          <dt>Password sign-in address</dt>
          <dd>{account.signInEmail ?? 'None yet'}</dd>
        </dl>
        <Form label="Save name" busy="Saving…" run={async () => {
          await call('PATCH', '/v1/me', {name: name.trim()});
          await refresh();
          reload();
          toast({message: 'Your name is saved.'});
        }}>
          <Field label="Name" name="name" maxLength={100} autoComplete="name" value={name} onChange={event => setName(event.target.value)} hint="Shown to your teammates." />
        </Form>
      </div>
    </section>
  );
}

/**
 * The account page: your name and addresses, the ways you can sign in, and where you are signed in. Changes to how you
 * sign in ask for a recent sign-in in a sheet, and then repeat what you were doing. `result` is what a provider link
 * attempt said (done, taken or failed), if anything.
 */
export function Account({result}: {result?: string | null}) {
  const {call, refresh} = useServices();
  const [data, setData] = useState<{account: Me; sessions: SessionItem[]} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const reload = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    let current = true;
    Promise.all([call<Me>('GET', '/v1/me'), call<{items: SessionItem[]}>('GET', '/v1/me/sessions')]).then(
      ([account, sessions]) => { if (current) setData({account, sessions: sessions.items}); },
      failure => { if (current) setError(explain(failure)); });
    return () => { current = false; };
  }, [call, version]);
  const loaded = data !== null;
  useEffect(() => { if (loaded) heading.current?.focus(); }, [loaded]);
  const [kind, text] = (result ? linkResults[result] : undefined) ?? [];
  return (
    <>
      <div className="head"><div><h1 tabIndex={-1} ref={heading}>Your account</h1><p>Your name, how you sign in, and the devices that are signed in.</p></div></div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {!data && !error ? <p className="muted" role="status">Loading…</p> : null}
      {data ? (
        <ReauthProvider hasPassword={data.account.hasPassword}>
          <div className="account-stack">
            {kind && text ? <Notice kind={kind}>{text}</Notice> : null}
            <Profile key={data.account.name ?? ''} account={data.account} reload={reload} />
            <Methods account={data.account} reload={reload} />
            <Factors />
            <Keys title="Personal access keys" purpose="A key lets a script or a pipeline act as you, with only the permissions you choose. It never reaches more than you do, and it stops when you lose access." />
            <Handoffs />
            <SecurityRecord />
            <Sessions items={data.sessions} reload={reload} left={() => { void refresh().then(() => navigate('#/')); }} />
          </div>
        </ReauthProvider>
      ) : null}
    </>
  );
}
