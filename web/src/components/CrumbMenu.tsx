import {useEffect, useRef, useState} from 'react';

export interface MenuLink {
  label: string;
  href: string;
  current?: boolean;
}

/**
 * The current breadcrumb with a small menu of its neighbours, such as the other projects of a workspace. It is a
 * disclosure of plain links: Escape closes it and returns focus to the button, and a click elsewhere closes it.
 */
export function CrumbMenu({label, items, title}: {label: string; items: readonly MenuLink[]; title: string}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <span className="crumb-menu" ref={root} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <span className="here" aria-current="page">{label}</span>
      <button type="button" className="iconbtn sm" ref={button} aria-expanded={open} aria-label={title} onClick={() => setOpen(!open)}>
        <svg className="chev" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <ul className="switcher" aria-label={title}>
          {items.map(item => (
            <li key={item.href}><a href={item.href} aria-current={item.current ? 'page' : undefined} onClick={() => setOpen(false)}>{item.label}{item.current ? <span aria-hidden="true">✓</span> : null}</a></li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}
