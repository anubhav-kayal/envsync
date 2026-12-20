import {useEffect, useState} from 'react';
import {ApiError} from '../api';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {Otp} from '../components/Otp';
import {SheetForm} from '../components/SheetForm';
import {useServices} from '../services';
import type {FactorStatus} from '../types';
import {LinkButton} from './SignInForms';

type Way = 'code' | 'recovery' | 'passkey';
const wayName: Record<Way, string> = {code: 'my authenticator app', recovery: 'a recovery code', passkey: 'a passkey'};

/**
 * Asks for a fresh second factor, in a sheet, before a protected action: the six digits from the authenticator app, a
 * passkey, or one recovery code. A good answer unlocks protected actions on this browser's session only, for ten minutes,
 * and then `onVerified` runs the action again without retyping it. A typed code is never kept.
 */
export function VerifySheet({open, onClose, onVerified}: {open: boolean; onClose: () => void; onVerified: () => Promise<void>}) {
  const {call, passkeys} = useServices();
  // Until the server says what the person has, assume an authenticator app, which is what everyone had before passkeys.
  const [has, setHas] = useState({authenticator: true, passkey: false});
  const [way, setWay] = useState<Way>('code');
  const [digits, setDigits] = useState('');
  const [typed, setTyped] = useState('');
  useEffect(() => {
    // A browser that cannot use passkeys has nothing to learn here: the authenticator app and recovery codes are always offered.
    if (!open || !passkeys.supported) return;
    let current = true;
    call<FactorStatus>('GET', '/v1/me/factors').then(found => {
      if (!current || !found?.authenticator) return;
      const next = {authenticator: found.authenticator.enabled, passkey: (found.passkeys?.length ?? 0) > 0};
      setHas(next);
      setWay(next.authenticator ? 'code' : next.passkey ? 'passkey' : 'code');
    }, () => {});
    return () => { current = false; };
  }, [open, call, passkeys]);
  const close = () => { setDigits(''); setTyped(''); setWay(has.authenticator ? 'code' : has.passkey ? 'passkey' : 'code'); onClose(); };
  const others = (['code', 'passkey', 'recovery'] as Way[]).filter(item => item !== way && (item === 'recovery' || has[item === 'code' ? 'authenticator' : 'passkey']));
  return (
    <SheetForm open={open} title="Check it is you" purpose="This needs your second factor. It unlocks protected actions in this browser for 10 minutes."
      submit={way === 'passkey' ? 'Use passkey and continue' : 'Check and continue'} busy={way === 'passkey' ? 'Waiting for your passkey…' : 'Checking…'} onClose={close} onDone={close}
      run={async () => {
        try {
          if (way === 'passkey') {
            const options = await call<Record<string, unknown>>('POST', '/v1/me/verify/passkey');
            await call('POST', '/v1/me/verify', {passkey: await passkeys.get(options)});
          } else if (way === 'recovery') {
            if (!typed.trim()) throw new ApiError(400, 'code', 'Enter one of your recovery codes.');
            await call('POST', '/v1/me/verify', {recovery: typed.trim()});
          } else {
            if (digits.length !== 6) throw new ApiError(400, 'code', 'Enter all six digits from your app.');
            await call('POST', '/v1/me/verify', {code: digits});
          }
        } finally {
          setDigits('');
          setTyped('');
        }
        await onVerified();
      }}>
      {way === 'recovery'
        ? <Field label="Recovery code" name="recovery" autoComplete="off" spellCheck={false} value={typed} onChange={event => setTyped(event.target.value)} hint="Each recovery code works once." />
        : way === 'passkey'
          ? <Notice kind="info">Your browser will ask you to confirm with your passkey.</Notice>
          : <Otp label="Code from your app" value={digits} onChange={setDigits} />}
      <p className="alt">{others.map((item, index) => (
        <span key={item}>{index ? ' · ' : ''}<LinkButton onClick={() => { setWay(item); setDigits(''); setTyped(''); }}>{'Use ' + wayName[item] + ' instead'}</LinkButton></span>
      ))}</p>
    </SheetForm>
  );
}
