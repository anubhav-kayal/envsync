import {api} from './api.js';
import {createReport} from './app.js';
import {dom} from './dom.js';
import {createSignIn} from './sign-in.js';

/**
 * Starts the dashboard. `context` carries everything that is not a module: the document, fetch, the
 * location and history. Handlers are in place before the first await, so the page works while the
 * server is still answering.
 *
 * Today's mode (no accounts) is the report page alone. In accounts mode the top bar also holds the
 * account, and a signed-out visitor sees the sign-in panel beside the sample report.
 */
export async function start(context) {
  const {document, fetch, location, history} = context;
  const {byId, h} = dom(document);
  const report = createReport({document, fetch});
  const methods = await fetch('/v1/auth/methods').then(response => response.ok ? response.json() : {}, () => ({}));
  if (methods.password !== true) {
    await report.sessionProjects(methods).catch(() => {});
    return;
  }

  const call = api(fetch);
  let person = null;

  const signIn = createSignIn({
    document, fetch, methods,
    async signedIn() {
      await refresh();
      location.hash = '#/';
      byId('main').scrollIntoView?.({block: 'start'});
      report.sessionProjects(methods, false).catch(() => {});
    },
  });

  async function refresh() {
    person = await call('GET', '/v1/me').catch(() => null);
    paint();
  }

  /** The top bar's account area: who is signed in and how to leave, or how to sign in. */
  function paint() {
    const nav = byId('account-nav');
    nav.hidden = false;
    nav.replaceChildren(...(person ? [
      h('span', {className: 'who'}, h('span', {className: 'mark', 'aria-hidden': 'true'}, '●'), person.name || person.email || 'Signed in'),
      h('form', {method: 'post', action: '/auth/logout'}, h('button', {className: 'secondary', type: 'submit'}, 'Sign out')),
    ] : [
      h('a', {className: 'primary', href: '#/sign-in'}, 'Sign in'),
    ]));
    byId('sign-in').hidden = Boolean(person);
  }

  const reason = new URLSearchParams(location.search).get('sign-in');
  if (reason) history.replaceState(null, '', location.pathname + location.hash);
  await refresh();
  if (!person) signIn.show(reason);
  else report.sessionProjects(methods, false).catch(() => {});

  context.onHashChange?.(() => {
    if (location.hash === '#/sign-in' && !person) signIn.focus();
  });
}
