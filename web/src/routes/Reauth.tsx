import {createContext, useCallback, useContext, useState} from 'react';
import type {ReactNode} from 'react';
import {ApiError} from '../api';
import {Field} from '../components/Field';
import {Notice} from '../components/Form';
import {SheetForm} from '../components/SheetForm';
import {ButtonLink} from '../components/Button';
import {useToast} from '../components/Toast';
import {useServices} from '../services';

type Ask = (retry: () => Promise<void>) => void;
const Context = createContext<Ask | null>(null);

/** True when the server wants a sign-in within the last 10 minutes before it will change how someone signs in. */
export const needsRecent = (error: unknown): boolean => error instanceof ApiError && error.code === 'recent_signin';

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
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null);
  const [password, setPassword] = useState('');
  const ask = useCallback<Ask>(next => setRetry(() => next), []);
  const close = () => { setRetry(null); setPassword(''); };
  return (
    <Context.Provider value={ask}>
      {children}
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
