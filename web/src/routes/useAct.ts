import {useCallback} from 'react';
import {proofFor, useReauth} from './Reauth';

/**
 * Runs a change. When the server wants a sign-in within the last 10 minutes, or a fresh second factor, the matching sheet
 * opens and the same change runs again once it is confirmed; any other failure is thrown to the caller.
 */
export function useAct(): (change: () => Promise<void>) => Promise<void> {
  const ask = useReauth();
  return useCallback(async change => {
    try {
      await change();
    } catch (error) {
      const proof = proofFor(error);
      if (!proof) throw error;
      ask(change, proof);
    }
  }, [ask]);
}
