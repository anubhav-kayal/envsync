import {useEffect, useState} from 'react';
import {useServices} from '../services';
import {Button} from './Button';

/**
 * Recovery codes, shown the one time they exist: the server keeps only digests. The person can copy them or save them
 * as a text file; each works once, in place of an authenticator code.
 */
export function RecoveryCodes({codes, onDone}: {codes: string[]; onDone?: () => void}) {
  const {download} = useServices();
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), 2500);
    return () => clearTimeout(timer);
  }, [copy]);
  const text = codes.join('\n') + '\n';
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }
  return (
    <div className="keybox" role="group" aria-label="Recovery codes">
      <p>Save these recovery codes now. Each works once, in place of an authenticator code, and they are not shown again.</p>
      <ul className="codes">{codes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
      <div className="row-actions">
        <Button small onClick={() => void copyAll()}>{copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed: select them by hand' : 'Copy all'}</Button>
        <Button small onClick={() => download('envsync-recovery-codes.txt', text)}>Download as a text file</Button>
        {onDone ? <Button small variant="primary" onClick={onDone}>I have saved them</Button> : null}
      </div>
      <span className="sr" role="status">{copy === 'copied' ? 'Recovery codes copied' : copy === 'failed' ? 'Copying failed' : ''}</span>
    </div>
  );
}
