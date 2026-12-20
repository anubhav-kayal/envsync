import type {KeyboardEvent} from 'react';

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  href: string;
}

/**
 * Underline tabs that are real links, so each one has an address and works with the back button. The current one
 * says so with aria-current; the arrow keys move between them and Home and End go to the ends.
 */
export function Tabs({items, current, label}: {items: readonly TabItem[]; current: string; label: string}) {
  function move(event: KeyboardEvent<HTMLElement>) {
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a')];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    const target = {ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: links.length - 1}[event.key];
    if (target === undefined) return;
    event.preventDefault();
    links[(target + links.length) % links.length]?.focus();
  }
  return (
    <nav className="tabs" aria-label={label} onKeyDown={move}>
      {items.map(item => (
        <a key={item.id} href={item.href} aria-current={item.id === current ? 'page' : undefined}>
          {item.label}{item.count === undefined ? null : <span className="count">{item.count}</span>}
        </a>
      ))}
    </nav>
  );
}
