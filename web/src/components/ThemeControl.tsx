import {useEffect, useRef, useState} from 'react';

export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];
export const themeNames: Record<Theme, string> = {system: 'Match my device', light: 'Light', dark: 'Dark'};
const key = 'envsync-theme';

/** The saved choice, or "system" when there is none, it is not one of the three or storage is blocked. */
export function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(key);
    return themes.find(theme => theme === value) ?? 'system';
  } catch {
    return 'system';
  }
}

/** Shows a choice. "system" removes the override, so the device's own setting decides. */
export function applyTheme(choice: Theme): void {
  if (choice === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', choice);
}

function remember(choice: Theme): void {
  try {
    localStorage.setItem(key, choice);
  } catch {
    // Not remembered; the choice still applies to this page.
  }
}

/** The theme button in the top bar. It opens a small menu of the three choices and applies the saved one on load. */
export function ThemeControl() {
  const [choice, setChoice] = useState<Theme>(savedTheme);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => applyTheme(choice), [choice]);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  function pick(next: Theme) {
    setChoice(next);
    remember(next);
    setOpen(false);
    button.current?.focus();
  }
  return (
    <div className="themes" ref={root} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <button type="button" className="iconbtn" ref={button} aria-haspopup="menu" aria-expanded={open}
        aria-label={'Theme: ' + themeNames[choice]} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.6 5.6 0 016.4 2.5a5.6 5.6 0 107.1 7.1z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <div className="theme-menu" role="menu" aria-label="Theme">
          {themes.map(theme => (
            <button key={theme} type="button" role="menuitemradio" aria-checked={theme === choice} onClick={() => pick(theme)} autoFocus={theme === choice}>
              {themeNames[theme]}{theme === choice ? <span aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
