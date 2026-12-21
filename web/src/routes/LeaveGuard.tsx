import {useEffect, useRef, useState} from 'react';
import {Button} from '../components/Button';
import {Sheet} from '../components/Sheet';

/**
 * Stops leaving a page with edits that are not stored. While `count` is above zero, a move to another address in the
 * dashboard is put back and a sheet asks first (Stay, or Leave and drop the edits), and closing or reloading the tab
 * asks through the browser's own prompt. With nothing waiting it does nothing at all.
 */
export function LeaveGuard({count, where}: {count: number; where: string}) {
  const here = useRef(window.location.hash);
  const allowed = useRef(false);
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!count) return;
    here.current = window.location.hash;
    const moved = () => {
      const to = window.location.hash;
      if (allowed.current) { allowed.current = false; here.current = to; return; }
      if (to === here.current) return;
      // The address is put back before anything reads it, so the page the person is on stays as it is.
      window.history.replaceState(window.history.state, '', here.current || '#');
      setTarget(to);
    };
    const closing = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('hashchange', moved);
    window.addEventListener('beforeunload', closing);
    return () => { window.removeEventListener('hashchange', moved); window.removeEventListener('beforeunload', closing); };
  }, [count]);
  const stay = () => setTarget(null);
  function leave() {
    allowed.current = true;
    const to = target ?? '';
    setTarget(null);
    window.location.hash = to;
  }
  return (
    <Sheet open={target !== null && count > 0} title="Leave without storing?" purpose={count + (count === 1 ? ' edit' : ' edits') + ' in ' + where + (count === 1 ? ' is' : ' are') + ' not stored yet. Leaving drops them.'}
      onClose={stay} footer={<>
        <Button onClick={stay}>Stay and keep editing</Button>
        <Button variant="danger-solid" onClick={leave}>{'Leave and drop ' + (count === 1 ? 'the edit' : count + ' edits')}</Button>
      </>}>
      <p className="muted">Your edits wait in this page only. Nothing has been sent to the server.</p>
    </Sheet>
  );
}
