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

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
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
