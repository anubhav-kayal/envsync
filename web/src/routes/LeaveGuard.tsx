import {useEffect, useRef, useState} from 'react';
import {Button} from '../components/Button';
import {Sheet} from '../components/Sheet';
import {blockNavigation} from '../router';

/**
 * Stops leaving a page with edits that are not stored. While `count` is above zero, a move to another address in the
 * dashboard is held (the address is put back before any route changes) and a sheet asks first (Stay, or Leave and drop the edits), and closing or reloading the tab
 * asks through the browser's own prompt. With nothing waiting it does nothing at all.
 */
export function LeaveGuard({count, where}: {count: number; where: string}) {
  const allowed = useRef(false);
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!count) return;
    // The router asks before it changes route, so this page is still on screen, with its edits, whatever is clicked.
    const release = blockNavigation(to => {
      if (allowed.current) { allowed.current = false; return false; }
      setTarget(to);
      return true;
    });
    const closing = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', closing);
    return () => { release(); window.removeEventListener('beforeunload', closing); };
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
