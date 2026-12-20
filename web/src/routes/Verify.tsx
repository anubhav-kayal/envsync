import {useState} from 'react';
import {ApiError} from '../api';
import {Field} from '../components/Field';
import {Otp} from '../components/Otp';
import {SheetForm} from '../components/SheetForm';
import {useServices} from '../services';
import {LinkButton} from './SignInForms';

/**
 * Asks for a fresh second factor, in a sheet, before a protected action: the six digits from the authenticator app or
 * one recovery code. A good answer unlocks protected actions on this browser's session only, for ten minutes, and then
 * `retry` runs the action again without retyping it. The typed code is never kept.
 */
export function VerifySheet({open, onClose, onVerified}: {open: boolean; onClose: () => void; onVerified: () => Promise<void>}) {
  const {call} = useServices();
  const [recovery, setRecovery] = useState(false);
  const [digits, setDigits] = useState('');
  const [typed, setTyped] = useState('');
  const close = () => { setDigits(''); setTyped(''); setRecovery(false); onClose(); };
  return (
    <SheetForm open={open} title="Check it is you" purpose="This needs your second factor. It unlocks protected actions in this browser for 10 minutes."
      submit="Check and continue" busy="Checking…" onClose={close} onDone={close}
      run={async () => {
        try {
          if (recovery) {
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
      {recovery
        ? <Field label="Recovery code" name="recovery" autoComplete="off" spellCheck={false} value={typed} onChange={event => setTyped(event.target.value)} hint="Each recovery code works once." />
        : <Otp label="Code from your app" value={digits} onChange={setDigits} />}
      <p className="alt"><LinkButton onClick={() => { setRecovery(!recovery); setDigits(''); setTyped(''); }}>{recovery ? 'Use my authenticator app instead' : 'Use a recovery code instead'}</LinkButton></p>
    </SheetForm>
  );
}
