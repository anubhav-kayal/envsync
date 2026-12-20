import {useEffect, useState} from 'react';

/** A command to run, with a Copy button that says what happened, including when the browser refuses. */
export function Cmd({command, prompt = '$'}: {command: string; prompt?: string}) {
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (result === 'idle') return;
    const timer = setTimeout(() => setResult('idle'), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }
  return (
    <div className="cmd">
      <span className="p" aria-hidden="true">{prompt}</span>
      <code>{command}</code>
      <button type="button" onClick={copy} aria-label={'Copy command: ' + command}>
        {result === 'copied' ? 'Copied' : result === 'failed' ? 'Copy failed: select it by hand' : 'Copy'}
      </button>
      <span className="sr" role="status">{result === 'copied' ? 'Command copied' : result === 'failed' ? 'Copying failed' : ''}</span>
    </div>
  );
}
