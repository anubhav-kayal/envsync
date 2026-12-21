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

// One listener for the whole page, so a guard can answer before any component sees the new address.
function changed(): void {
  const to = window.location.hash;
  if (blocker && to !== accepted && blocker(to)) {
    window.history.replaceState(window.history.state, '', accepted || '#');
    return;
  }
  accepted = to;
  for (const listener of [...listeners]) listener();
}

let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  accepted = window.location.hash;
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
