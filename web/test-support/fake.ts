import {ServicesProvider} from '../src/services';
import type {Storage} from '../src/services';
import type {Me, Methods} from '../src/types';
import type {Passkeys} from '../src/webauthn';
import type {ReactNode} from 'react';
import {createElement} from 'react';

export interface Seen {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Answer = unknown | ((body: unknown, seen: Seen) => unknown);

/** A problem answer as the server sends it. */
export const problem = (status: number, title: string, code?: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({title, status, code}), {status, headers: {'content-type': 'application/problem+json', ...headers}});

/** A fake server: routes are "METHOD /path"; an unlisted route answers 404. Every request is recorded in `seen`. */
export function fakeServer(routes: Record<string, Answer>) {
  const seen: Seen[] = [];
  async function fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const entry = {method, path: input, body, headers: (init.headers ?? {}) as Record<string, string>};
    seen.push(entry);
    const route = routes[method + ' ' + input];
    if (route === undefined) return problem(404, 'Not found.');
    const answer = typeof route === 'function' ? await (route as (body: unknown, seen: Seen) => unknown)(body, entry) : route;
    return answer instanceof Response ? answer : Response.json(answer);
  }
  return {fetch, seen, paths: () => seen.map(item => item.method + ' ' + item.path)};
}

export function memoryStorage(initial: Record<string, string> = {}): Storage & {map: Map<string, string>} {
  const map = new Map(Object.entries(initial));
  return {map, read: key => map.get(key) ?? null, write: (key, value) => void map.set(key, value)};
}

export const ann: Me = {id: 'u1', name: 'Ann Example', email: 'ann@example.test', emailVerified: true, signInEmail: 'ann@example.test', hasPassword: true, identities: []};

/** Wraps a screen in the services it expects. */
export function withServices(node: ReactNode, options: {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  methods?: Methods;
  storage?: Storage;
  assign?: (url: string) => void;
  download?: (name: string, text: string) => void;
  passkeys?: Passkeys;
  person?: Me | null;
  refresh?: () => Promise<Me | null>;
}) {
  return createElement(ServicesProvider, {methods: {password: true, oidc: false, signup: 'invite'}, ...options, children: node});
}
