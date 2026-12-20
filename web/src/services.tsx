import {createContext, useContext, useMemo} from 'react';
import type {ReactNode} from 'react';
import {createCall} from './api';
import type {Call, Fetch} from './api';
import type {Me, Methods} from './types';
import {browserPasskeys} from './webauthn';
import type {Passkeys} from './webauthn';

/** The browser's saved choices. Storage can be blocked, and then nothing is remembered. */
export interface Storage {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

export const browserStorage: Storage = {
  read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Not remembered; the choice still applies to this page.
    }
  },
};

/** Everything a screen needs from outside React, passed in so a test can give it a fake server. */
export interface Services {
  fetch: Fetch;
  call: Call;
  methods: Methods;
  storage: Storage;
  /** Sends the whole browser to another address, such as a provider's sign-in. */
  assign: (url: string) => void;
  /** Hands a text file to the browser to save. */
  download: (name: string, text: string) => void;
  /** The browser's passkeys. */
  passkeys: Passkeys;
  /** The signed-in person, or null; undefined while it is not known yet. */
  person: Me | null;
  /** Reads the sign-in again, then returns the person. */
  refresh: () => Promise<Me | null>;
}

const Context = createContext<Services | null>(null);

/** Saves text as a file through a temporary link, so nothing is sent anywhere. */
export function browserDownload(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], {type: (name.endsWith('.txt') ? 'text/plain' : 'text/csv') + ';charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const browserAssign = (url: string) => window.location.assign(url);

export function ServicesProvider({fetch, methods, storage = browserStorage, assign = browserAssign, download = browserDownload, passkeys = browserPasskeys, person = null, refresh, children}: {
  fetch: Fetch;
  methods: Methods;
  storage?: Storage;
  assign?: (url: string) => void;
  download?: (name: string, text: string) => void;
  passkeys?: Passkeys;
  person?: Me | null;
  refresh?: () => Promise<Me | null>;
  children: ReactNode;
}) {
  const value = useMemo<Services>(() => ({
    fetch, call: createCall(fetch), methods, storage, assign, download, passkeys, person, refresh: refresh ?? (async () => person),
  }), [fetch, methods, storage, assign, download, passkeys, person, refresh]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useServices(): Services {
  const value = useContext(Context);
  if (!value) throw new Error('useServices needs a ServicesProvider around the app');
  return value;
}
