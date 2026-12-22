import {useEffect, useRef} from 'react';
import type {ReactNode} from 'react';
import type {FindAnswer} from '../types';
import {Avatar} from './Avatar';
import {CrumbMenu} from './CrumbMenu';
import type {MenuLink} from './CrumbMenu';
import {FindBox} from './FindBox';
import {ThemeControl} from './ThemeControl';

export interface Crumb {
  label: string;
  href?: string;
  /** Other places at this level, such as the projects of the same workspace; the current crumb then gets a menu. */
  menu?: {title: string; items: readonly MenuLink[]};
}

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

const search = <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;

/**
 * The sticky top bar: logo and wordmark, breadcrumbs, the "find a variable" field with its "/" hint, the theme
 * button and the signed-in person. There is no sidebar. Pressing "/" anywhere outside a field focuses Find.
 */
export function TopBar({crumbs, user, accountHref, signOut, onFind, findHref, lookup}: {crumbs: readonly Crumb[]; user?: string; accountHref?: string; signOut?: boolean; onFind?: (query: string) => void; findHref?: string; lookup?: (query: string) => Promise<FindAnswer>}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function slash(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const field = input.current;
      // A sheet owns the keyboard while open, and on a phone the field is hidden behind the find icon.
      if (!field || document.body.classList.contains('sheet-open') || getComputedStyle(field.parentElement ?? field).display === 'none') return;
      event.preventDefault();
      field.focus();
    }
    document.addEventListener('keydown', slash);
    return () => document.removeEventListener('keydown', slash);
  }, []);
  return (
    <header className="bar">
      <a className="brand" href="#/" aria-label="EnvSync home">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7" fill="currentColor" /><rect x="6" y="8" width="12" height="2.6" rx="1.3" fill="var(--canvas)" /><rect x="6" y="13.4" width="7" height="2.6" rx="1.3" fill="var(--canvas)" /><circle cx="16.7" cy="14.7" r="1.7" fill="#0e9f6e" /></svg>
        EnvSync
      </a>
      <nav className="crumbs" aria-label="Location">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <span key={index} className={last ? 'crumb' : 'crumb hide-sm'}>
              {index > 0 ? <span className="sep" aria-hidden="true">/</span> : null}
              {last && crumb.menu ? <CrumbMenu label={crumb.label} items={crumb.menu.items} title={crumb.menu.title} />
                : last ? <span className="here" aria-current="page">{crumb.label}</span>
                : crumb.href ? <a href={crumb.href}>{crumb.label}</a> : <span>{crumb.label}</span>}
            </span>
          );
        })}
      </nav>
      {onFind ? <FindBox inputRef={input} onFind={onFind} lookup={lookup} /> : null}
      {onFind ? <a className="iconbtn find-icon" href={findHref} aria-label="Find a variable in any project">{search}</a> : null}
      <ThemeControl />
      {user ? (accountHref
        ? <a className="who" href={accountHref}><Avatar name={user} decorative /><span className="name">{user}</span><span className="sr">, your account</span></a>
        : <div className="who"><Avatar name={user} /><span className="name">{user}</span></div>) : null}
      {signOut ? <form className="signout" method="post" action="/auth/logout"><button type="submit" className="btn sm ghost">Sign out</button></form> : null}
    </header>
  );
}

/** The frame every screen sits in: a skip link, the top bar and the page itself. */
export function Shell({crumbs, user, accountHref, signOut, onFind, findHref, lookup, children}: {crumbs: readonly Crumb[]; user?: string; accountHref?: string; signOut?: boolean; onFind?: (query: string) => void; findHref?: string; lookup?: (query: string) => Promise<FindAnswer>; children: ReactNode}) {
  return (
    <>
      <a className="skip" href="#main" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <TopBar crumbs={crumbs} user={user} accountHref={accountHref} signOut={signOut} onFind={onFind} findHref={findHref} lookup={lookup} />
      <main className="page" id="main" tabIndex={-1}>{children}</main>
    </>
  );
}
