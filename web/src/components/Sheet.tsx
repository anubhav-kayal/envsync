import {useEffect, useId, useRef} from 'react';
import type {KeyboardEvent, ReactNode} from 'react';
import {createPortal} from 'react-dom';

const focusable = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** How many open sheets hold each page element inert, so closing one sheet never frees what another still covers. */
const holds = new WeakMap<Element, number>();

function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(focusable)].filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
}

/**
 * Where every form lives: a panel that slides in from the right (a bottom sheet on a phone), never a centred
 * modal. It has a head with the title and one line of purpose, a scrolling body and a sunken footer for the actions.
 * While open it traps focus, closes on Escape or a click on the scrim, makes the page behind it inert, and hands
 * focus back to whatever opened it.
 */
export function Sheet({open, title, purpose, onClose, children, footer}: {
  open: boolean;
  title: string;
  purpose?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.classList.add('sheet-open');
    // The page behind stops being reachable by keyboard and screen reader; overlays such as the toasts stay live.
    const hidden = [...document.body.children].filter((element): element is HTMLElement =>
      element instanceof HTMLElement && !element.hasAttribute('data-overlay'));
    for (const element of hidden) {
      holds.set(element, (holds.get(element) ?? 0) + 1);
      element.setAttribute('inert', '');
    }
    const body = panel.current?.querySelector<HTMLElement>('.sheet-body');
    const start = (body ? tabbable(body)[0] : undefined) ?? (panel.current ? tabbable(panel.current)[0] : undefined) ?? panel.current;
    start?.focus();
    return () => {
      document.body.classList.remove('sheet-open');
      for (const element of hidden) {
        const left = (holds.get(element) ?? 1) - 1;
        holds.set(element, left);
        if (left <= 0) element.removeAttribute('inert');
      }
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  if (!open) return null;

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close.current();
      return;
    }
    if (event.key !== 'Tab' || !panel.current) return;
    const stops = tabbable(panel.current);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) {
      event.preventDefault();
      panel.current.focus();
    } else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <>
      <div className="scrim" data-overlay onClick={() => close.current()} />
      <div className="sheet-root" data-overlay>
        <div className="sheet docked" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel} onKeyDown={keys}>
          <div className="sheet-head">
            <div><h4 id={titleId}>{title}</h4>{purpose ? <p>{purpose}</p> : null}</div>
            <button type="button" className="iconbtn" aria-label="Close" onClick={() => close.current()}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            </button>
          </div>
          <div className="sheet-body">{children}</div>
          {footer ? <div className="sheet-foot">{footer}</div> : null}
        </div>
      </div>
    </>,
    document.body,
  );
}
