// Gives every component test a browser-like page (happy-dom) and cleans up after each test.
// This module must be imported before React or Testing Library, so it comes first in every test file.
import {Window} from 'happy-dom';
import {afterEach} from 'node:test';

const g = globalThis as Record<string, unknown>;
// Node's own timers, URL and fetch stay; everything else a page has comes from the happy-dom window.
const keep = new Set(['console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
  'structuredClone', 'URL', 'URLSearchParams', 'performance', 'process', 'globalThis', 'undefined', 'NaN', 'Infinity']);
// Names Node also has, where the page's own version is the one React and the DOM events need.
const replace = new Set(['navigator', 'Event', 'EventTarget', 'CustomEvent', 'MessageEvent', 'localStorage', 'sessionStorage']);

if (!g.__envsyncDom) {
  const window = new Window({url: 'http://localhost:8080/', width: 1280, height: 800});
  for (const name of Object.getOwnPropertyNames(window)) {
    if (keep.has(name) || name === 'window' || name === 'self') continue;
    if (name in globalThis && !replace.has(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (!descriptor) continue;
    try {
      Object.defineProperty(globalThis, name, {...descriptor, configurable: true});
    } catch {
      // A few names are fixed by Node; the page works without them.
    }
  }
  Object.defineProperty(globalThis, 'window', {value: globalThis, configurable: true, writable: true});
  Object.defineProperty(globalThis, 'self', {value: globalThis, configurable: true, writable: true});
  // Functions copied from the window still expect the window as `this`.
  for (const name of ['getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'scrollTo']) {
    const fn = (window as unknown as Record<string, (...args: unknown[]) => unknown>)[name];
    if (typeof fn === 'function') g[name] = fn.bind(window);
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.__envsyncDom = window;
}

/** The happy-dom window behind the globals, for a test that needs to change its size or settings. */
export const happyWindow = g.__envsyncDom as Window;

const testing = await import('@testing-library/react');
afterEach(() => {
  testing.cleanup();
  document.body.className = '';
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
  window.location.hash = '';
});

export const {render, screen, fireEvent, act, within, waitFor, renderHook, cleanup} = testing;
