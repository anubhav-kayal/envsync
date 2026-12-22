import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Glyph} from './State';
import type {StateKind} from './states';

export interface ToastOptions {
  message: string;
  /** Shown as an Undo button. Calling it dismisses the notice. */
  undo?: () => void;
  /** A link to the thing the notice is about, such as the activity entry of what was just stored. */
  link?: {label: string; href: string};
  kind?: StateKind;
  /** Milliseconds before it goes away. A notice with Undo stays longer by default. */
  duration?: number;
}

interface Item extends ToastOptions {
  id: number;
}

const Notify = createContext<((options: ToastOptions) => void) | null>(null);

/** Ink notices at the bottom right, announced politely to a screen reader. At most three are kept. */
export function ToastProvider({children}: {children: ReactNode}) {
  const [items, setItems] = useState<Item[]>([]);
  const next = useRef(1);
  const notify = useCallback((options: ToastOptions) => {
    setItems(current => [...current, {...options, id: next.current++}].slice(-3));
  }, []);
  const dismiss = useCallback((id: number) => setItems(current => current.filter(item => item.id !== id)), []);
  const value = useMemo(() => notify, [notify]);
  return (
    <Notify.Provider value={value}>
      {children}
      {createPortal(
        <div className="toasts" data-overlay role="status" aria-live="polite" aria-relevant="additions text">
          {items.map(item => <ToastItem key={item.id} item={item} dismiss={dismiss} />)}
        </div>,
        document.body,
      )}
    </Notify.Provider>
  );
}

function ToastItem({item, dismiss}: {item: Item; dismiss: (id: number) => void}) {
  const {id, duration = item.undo ? 10000 : 6000} = item;
  useEffect(() => {
    if (duration <= 0) return;
    const timer = setTimeout(() => dismiss(id), duration);
    return () => clearTimeout(timer);
  }, [id, duration, dismiss]);
  return (
    <div className="toast">
      <Glyph kind={item.kind ?? 'ok'} />
      <span>{item.message}</span>
      {item.link ? <a href={item.link.href} onClick={() => dismiss(id)}>{item.link.label}</a> : null}
      {item.undo ? <button type="button" onClick={() => { item.undo?.(); dismiss(id); }}>Undo</button> : null}
    </div>
  );
}

/** Returns the function that shows a notice. */
export function useToast(): (options: ToastOptions) => void {
  const notify = useContext(Notify);
  if (!notify) throw new Error('useToast needs a ToastProvider around the app');
  return notify;
}
