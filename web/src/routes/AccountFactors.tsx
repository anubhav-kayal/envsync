import {useCallback, useEffect, useState} from 'react';
import {ApiError, explain} from '../api';
import {Button} from '../components/Button';
import {Notice} from '../components/Form';
import {Otp} from '../components/Otp';
import {QrCode} from '../components/QrCode';
import {RecoveryCodes} from '../components/RecoveryCodes';
import {Sheet} from '../components/Sheet';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {FactorStatus} from '../types';
import {Passkeys} from './AccountPasskeys';
import {proofFor, useReauth} from './Reauth';

interface Begun {
  secret: string;
  uri: string;
}

/** The key as groups of four, easier to read and type; the server takes it either way. */
const grouped = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

/**
 * Setting up an authenticator app: the QR code and the same key as text, then the first code from the app, and last the
 * recovery codes, shown once. Nothing is on until the code is confirmed.
 */
function Setup({begun, onClose, onDone}: {begun: Begun | null; onClose: () => void; onDone: () => void}) {
  const {call} = useServices();
  const [digits, setDigits] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const close = () => { setDigits(''); setCodes(null); onClose(); };
  return (
    <>
      <SheetForm open={begun !== null && codes === null} title="Set up an authenticator app" purpose="Scan the code with an app such as Aegis, 2FAS or your password manager, then enter the six digits it shows."
        submit="Confirm and turn on" busy="Checking…" onClose={close}
        run={async () => {
          if (digits.length !== 6) throw new ApiError(400, 'code', 'Enter all six digits from your app.');
          try {
            const done = await call<{recovery: string[]}>('POST', '/v1/me/factors/authenticator/confirm', {code: digits});
            setCodes(done.recovery);
          } finally {
            setDigits('');
          }
        }}>
        {begun ? <QrCode text={begun.uri} label="Setup code for your authenticator app" /> : null}
        <p className="plain">Cannot scan it? Enter this key in your app instead, with time-based codes on.</p>
        <code className="setup-key" aria-label="Setup key">{begun ? grouped(begun.secret) : ''}</code>
        <Otp label="Code from your app" value={digits} onChange={setDigits} />
      </SheetForm>
      <Sheet open={codes !== null} title="Your authenticator is on" purpose="Keep these recovery codes somewhere safe. They are your way in if you lose your phone." onClose={() => { close(); onDone(); }}
        footer={<Button variant="primary" onClick={() => { close(); onDone(); }}>Done</Button>}>
        {codes ? <RecoveryCodes codes={codes} /> : null}
      </Sheet>
    </>
  );
}

/** Second factors on the account page: the authenticator app, with setup and removal, and the recovery codes. */
export function Factors() {
  const {call} = useServices();
  const toast = useToast();
  const ask = useReauth();
  const [status, setStatus] = useState<FactorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [begun, setBegun] = useState<Begun | null>(null);
  const [removing, setRemoving] = useState(false);
  const [version, setVersion] = useState(0);
  const [fresh, setFresh] = useState<string[] | null>(null);
  const reload = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    let current = true;
    call<FactorStatus>('GET', '/v1/me/factors').then(found => { if (current) setStatus(found); }, failure => {
      if (current && !(failure instanceof ApiError && failure.status === 404)) setError(explain(failure));
    });
    return () => { current = false; };
  }, [call, version]);
  async function guard(task: () => Promise<void>) {
    setError(null);
    try {
      await task();
    } catch (failure) {
      const proof = proofFor(failure);
      if (proof) ask(task, proof);
      else setError(explain(failure));
    }
  }
  const start = () => guard(async () => setBegun(await call<Begun>('POST', '/v1/me/factors/authenticator')));
  const renew = () => guard(async () => {
    const made = await call<{recovery: string[]}>('POST', '/v1/me/factors/recovery');
    setFresh(made.recovery);
    reload();
  });
  const remove = async () => {
    await call('DELETE', '/v1/me/factors/authenticator');
    reload();
    toast({message: status?.passkeys?.length ? 'Your authenticator is removed. Your passkeys stay on.' : 'Your authenticator is removed. You sign in with your password alone.'});
  };
  if (!status && !error) return null;
  return (
    <section className="card" aria-labelledby="account-factors">
      <h3 id="account-factors">Second step at sign-in</h3>
      <div className="body">
        {error ? <Notice kind="error">{error}</Notice> : null}
        {status && !status.available ? <Notice kind="info">Authenticator setup is off on this server. Ask your administrator to set a key file, then come back.</Notice> : null}
        {status?.available ? (
          <ul className="arows" aria-label="Authenticator app">
            <li>
              <span className="who2"><b>Authenticator app</b><small>A six-digit code from your phone, asked for after your password.</small></span>
              <span className="row-actions">
                <State kind={status.authenticator.enabled ? 'ok' : 'unk'}>{status.authenticator.enabled ? 'On' : 'Off'}</State>
                {status.authenticator.enabled
                  ? <Button small variant="danger" onClick={() => setRemoving(true)}>Remove</Button>
                  : <Button small onClick={() => void start()}>Set up</Button>}
              </span>
            </li>
            {status.authenticator.enabled || status.passkeys?.length ? (
              <li>
                <span className="who2"><b>Recovery codes</b><small>{status.recovery.left + (status.recovery.left === 1 ? ' code' : ' codes') + ' left. Each works once.'}</small></span>
                <span className="row-actions">
                  {status.recovery.low ? <State kind="miss">Running low</State> : null}
                  <Button small onClick={() => void renew()}>Make new codes</Button>
                </span>
              </li>
            ) : null}
          </ul>
        ) : null}
        {status?.passkeys ? <Passkeys items={status.passkeys} limit={status.passkeyLimit ?? 10} onChange={reload} /> : null}
        {fresh ? <RecoveryCodes codes={fresh} onDone={() => setFresh(null)} /> : null}
      </div>
      <Setup begun={begun} onClose={() => setBegun(null)} onDone={reload} />
      <SheetForm open={removing} danger title="Remove your authenticator" purpose={status?.passkeys?.length ? 'Your passkeys stay on, and you use them at the second step.' : 'You will sign in with your password alone, and your recovery codes stop working.'}
        submit="Remove authenticator" busy="Removing…" onClose={() => setRemoving(false)} onDone={() => setRemoving(false)}
        run={async () => {
          try {
            await remove();
          } catch (failure) {
            const proof = proofFor(failure);
            if (!proof) throw failure;
            setRemoving(false);
            ask(remove, proof);
          }
        }}>
        <p className="plain">This turns off the second step for your account. Make a new one whenever you like.</p>
      </SheetForm>
    </section>
  );
}
