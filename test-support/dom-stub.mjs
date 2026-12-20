import {readFile} from 'node:fs/promises';

/** A small stand-in for a DOM element: enough to run the dashboard modules without a browser. */
export class Element {
  handlers = new Map();
  attributes = new Map();
  children = [];
  value = '';
  textContent = '';

  constructor(tag = 'div', document = undefined) {
    this.tagName = tag;
    this.document = document;
  }

  // A real DOM turns anything that is not a node into text, so `false` would show as the word "false".
  append(...children) {
    this.children.push(...children.map(child => child instanceof Element ? child : String(child)));
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  addEventListener(name, handler) {
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  focus() {
    if (this.document) this.document.focused = this;
  }

  scrollIntoView() {}

  requestSubmit() {
    this.trigger('submit');
  }

  /** Runs the handlers of an event and returns the event, so a test can see whether it was prevented. */
  trigger(name, extra = {}) {
    const event = {target: this, preventDefault() { event.prevented = true; }, ...extra};
    for (const handler of this.handlers.get(name) ?? []) handler(event);
    return event;
  }

  /** The visible text of this element and everything inside it. */
  text() {
    return [this.textContent, ...this.children.map(child => typeof child === 'string' ? child : child.text())]
      .filter(Boolean).join(' ');
  }

  /** Every element below this one that matches. */
  all(test) {
    const found = [];
    for (const child of this.children) {
      if (typeof child === 'string') continue;
      if (test(child)) found.push(child);
      found.push(...child.all(test));
    }
    return found;
  }

  find(test) {
    return this.all(test)[0];
  }

  /** The first button or link below this one whose text matches. */
  action(pattern) {
    const action = this.find(node => ['button', 'a'].includes(node.tagName) && pattern.test(node.text()));
    if (!action) throw new Error('No button or link matches ' + pattern);
    return action;
  }

  /** The first field below this one with this name. */
  field(name) {
    const field = this.find(node => ['input', 'select'].includes(node.tagName) && node.name === name);
    if (!field) throw new Error('No field named ' + name);
    return field;
  }
}

const markup = await readFile(new URL('../src/server/web/index.html', import.meta.url), 'utf8');

/**
 * Runs the real dashboard modules against a stub page built from index.html. `request` answers fetch.
 * Returns `get(id)` for the page's elements, plus the document, the location and the start promise.
 */
export async function launch(request, {hash = '', search = '', stored = {}} = {}) {
  const {start} = await import('../src/server/web/shell.js');
  const document = {focused: undefined, title: '', documentElement: new Element('html')};
  const ids = [...markup.matchAll(/\bid="([\w-]+)"/g)].map(match => match[1]);
  const elements = new Map(ids.map(id => [id, new Element('div', document)]));
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new Element(tag, document);
  const listeners = [];
  const location = {
    search,
    pathname: '/',
    current: hash,
    get hash() { return this.current; },
    set hash(value) {
      this.current = value.startsWith('#') ? value : '#' + value;
      for (const listener of listeners) listener();
    },
  };
  const history = {replaceState(_state, _title, url) { location.search = url.includes('?') ? url.slice(url.indexOf('?')) : ''; }};
  const saved = new Map(Object.entries(stored));
  const storage = {read: key => saved.get(key) ?? null, write: (key, value) => { saved.set(key, value); }};
  const downloads = [];
  const download = (name, text) => downloads.push({name, text});
  const started = start({document, fetch: request, location, history, storage, download, onHashChange: listener => listeners.push(listener)});
  return {get: id => elements.get(id), document, location, storage: saved, started, downloads};
}

export const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * A fake server for fetch. `routes` maps 'METHOD /path' to a function of the parsed JSON body that
 * returns a Response (or a plain value, sent as JSON). Every call is recorded in `calls`.
 */
export function fakeServer(routes) {
  const calls = [];
  const request = async (path, options = {}) => {
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({method, path, body, options});
    // A route may be named with or without its query string.
    const route = routes[method + ' ' + path] ?? routes[method + ' ' + path.split('?')[0]];
    if (!route) return Response.json({title: 'Resource not found', status: 404}, {status: 404});
    const answer = typeof route === 'function' ? await route(body, options) : route;
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return {request, calls, paths: () => calls.map(call => call.method + ' ' + call.path)};
}

export const problem = (status, title, code, headers = {}) =>
  Response.json({title, status, code}, {status, headers: {'content-type': 'application/problem+json', ...headers}});
