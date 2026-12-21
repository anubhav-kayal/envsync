import {createContext, useCallback, useContext, useState} from 'react';
import type {ReactNode} from 'react';
import {ApiError} from '../api';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {SheetForm} from '../components/SheetForm';
import {ButtonLink} from '../components/Button';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import {VerifySheet} from './Verify';

/** What proof a protected action wants: a recent sign-in (the password), or a fresh second factor. */
export type Proof = 'password' | 'factor';
type Ask = (retry: () => Promise<void>, proof?: Proof) => void;
const Context = createContext<Ask | null>(null);

/** True when the server wants a sign-in within the last 10 minutes before it will change how someone signs in. */
export const needsRecent = (error: unknown): boolean => error instanceof ApiError && error.code === 'recent_signin';
/** True when the server wants a second-factor check on this session first. */
export const needsVerify = (error: unknown): boolean => error instanceof ApiError && error.code === 'verify_required';
/** Which proof a failure asks for, or null when it asks for none. */
export const proofFor = (error: unknown): Proof | null => needsRecent(error) ? 'password' : needsVerify(error) ? 'factor' : null;

/** Asks the person to confirm it is them, in place, and then repeats the change they were making. */
export function useReauth(): Ask {
  const ask = useContext(Context);
  if (!ask) throw new Error('useReauth needs a ReauthProvider');
  return ask;
}

/**
 * Holds the "confirm it is you" sheet. A change that needs a recent sign-in calls `useReauth()(retry)`; the sheet asks for
 * the password (or offers a new provider sign-in to a person without one), and on success runs `retry` without retyping.
 */
export function ReauthProvider({hasPassword, children}: {hasPassword: boolean; children: ReactNode}) {
  const {call} = useServices();
  const toast = useToast();
  const [asked, setAsked] = useState<{retry: () => Promise<void>; proof: Proof} | null>(null);
  const retry = asked?.proof === 'password' ? asked.retry : null;
  const [password, setPassword] = useState('');
  const ask = useCallback<Ask>((next, proof = 'password') => setAsked({retry: next, proof}), []);
  const close = () => { setAsked(null); setPassword(''); };
  return (
    <Context.Provider value={ask}>
      {children}
      <VerifySheet open={asked?.proof === 'factor'} onClose={close}
        onVerified={async () => { await asked?.retry(); toast({message: 'Checked. Your change is made.'}); }} />
      <SheetForm open={retry !== null} title="Confirm it is you" purpose="This change needs a sign-in within the last 10 minutes, such as changing how you sign in or making a key." submit="Confirm and continue" busy="Confirming…"
        onClose={close}
        run={async () => {
          try {
            await call('POST', '/v1/me/reauth', {password});
          } finally {
            setPassword('');
          }
          await retry?.();
        }}
        onDone={() => { close(); toast({message: 'Confirmed. Your change is made.'}); }}>
        {hasPassword
          ? <Field label="Your current password" name="confirm" type="password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
          : <>
            <Notice kind="info">Your account has no password, so confirm with your provider instead.</Notice>
            <ButtonLink href="/auth/login">Sign in again with your provider</ButtonLink>
          </>}
      </SheetForm>
    </Context.Provider>
  );
}
