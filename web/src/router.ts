import {useMemo, useSyncExternalStore} from 'react';

/** A parsed fragment address such as #/project/billing/variables/DATABASE_URL?q=db. Segments are decoded. */
export interface Route {
  segments: string[];
  query: URLSearchParams;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseHash(hash: string): Route {
  const [path = '', ...rest] = hash.replace(/^#/, '').split('?');
  return {segments: path.split('/').filter(Boolean).map(decode), query: new URLSearchParams(rest.join('?'))};
}

/** Builds an address from plain segments, encoding each one, so a variable name can never change the route. */
export function hrefFor(...segments: string[]): string {
  return '#/' + segments.map(encodeURIComponent).join('/');
}

/**
 * Matches segments against a pattern where ":name" captures a segment, and returns the captures, or null.
 * The pattern must match all the segments: matchRoute(['project', 'billing'], 'project', ':name') is {name: 'billing'}.
 */
export function matchRoute(segments: readonly string[], ...pattern: string[]): Record<string, string> | null {
  if (segments.length !== pattern.length) return null;
  const found: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const segment = segments[index] ?? '';
    if (part.startsWith(':')) found[part.slice(1)] = segment;
    else if (part !== segment) return null;
  }
  return found;
}

const listeners = new Set<() => void>();
let blocker: ((to: string) => boolean) | null = null;
let accepted = '';
/** The number of the entry on screen, and the step through history a held address would have taken (null: a new entry). */
let position = 0;
let held: {to: string; step: -1 | 1 | null} | null = null;
/** The length of the history list when the last address was handled: a new entry makes it longer. */
let length = 0;

/** The number this router gave a history entry, or null for one it has not seen (a new entry has none). */
function numbered(): number | null {
  const state: unknown = window.history.state;
  const at = state !== null && typeof state === 'object' ? (state as {envsyncAt?: unknown}).envsyncAt : undefined;
  return typeof at === 'number' ? at : null;
}

/**
 * Numbers the entry on screen so a trip back or forward can be told from a new entry, and which way it went. A number is the
 * time it was made, and always above the one before it: the browser keeps at most 50 entries, so a count of them would not do.
 */
function number(): void {
  position = Math.max(Date.now(), position + 1);
  const state: unknown = window.history.state;
  window.history.replaceState({...(state !== null && typeof state === 'object' ? state : {}), envsyncAt: position}, '');
}

// One listener for the whole page, so a guard can answer before any component sees the new address.
function changed(): void {
  const to = window.location.hash;
  const at = numbered();
  // A new entry has no number (or, in some browsers, the number of the one before it); a trip through history has another one.
  const traveled = at !== null && at !== position;
  // An entry with no number is a new one, or one made before numbering (or by another page) reached by Back or Forward.
  // The list only grows for a new entry; when it did not grow the direction is unknown (a full list does not grow either).
  const grew = window.history.length > length;
  length = window.history.length;
  const unknown = at === null && !grew && to !== accepted;
  if (blocker && to !== accepted && blocker(to)) {
    if (unknown) {
      // Which way to step is not known, so never step: put the address back by rewriting this entry, and keep the address asked for.
      held = {to, step: null};
      window.history.replaceState(window.history.state, '', accepted);
      return;
    }
    // Step back to the entry that is on screen instead of rewriting the one landed on, so history keeps one entry for it.
    const step = traveled ? (at > position ? 1 : -1) : null;
    held = {to, step};
    // One step back toward the entry on screen; a longer jump lands on another held entry and is stepped back again.
    window.history.go(step === 1 ? -1 : step === -1 ? 1 : -1);
    return;
  }
  const fresh = !traveled && (at === null || to !== accepted);
  accepted = to;
  if (traveled) position = at;
  else if (fresh) number();
  for (const listener of [...listeners]) listener();
}

/** Goes where the last held address was heading: by the same step through history, or to a new entry. A jump of several entries ends on the first of them. */
export function continueNavigation(): void {
  const next = held;
  held = null;
  if (!next) return;
  if (next.step === null) window.location.hash = next.to;
  else window.history.go(next.step);
}

let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  accepted = window.location.hash;
  length = window.history.length;
  const at = numbered();
  if (at === null) number();
  else position = at;
  window.addEventListener('hashchange', changed);
}

function subscribe(listener: () => void): () => void {
  listen();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Lets a page hold the address while it has something to lose. The blocker gets the address being moved to and answers
 * true to keep the person where they are (the address is put back and no route changes). Returns the way to stop blocking.
 */
export function blockNavigation(blocks: (to: string) => boolean): () => void {
  listen();
  accepted = window.location.hash;
  blocker = blocks;
  return () => { if (blocker === blocks) blocker = null; };
}

/** The current route; the component re-renders when the fragment changes. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => '');
  return useMemo(() => parseHash(hash), [hash]);
}

/** Moves to an address built by hrefFor, or a plain "#/..." string. */
export function navigate(to: string): void {
  if (window.location.hash === to) return;
  window.location.hash = to;
}
