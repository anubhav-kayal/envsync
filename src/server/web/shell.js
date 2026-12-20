import {api} from './api.js';
import {createAccount} from './account.js';
import {createAccess} from './access.js';
import {createActivity} from './activity.js';
import {createDirectory} from './directory.js';
import {createJoin} from './join.js';
import {createPeople} from './people.js';
import {createReport} from './app.js';
import {dom} from './dom.js';
import {createSignIn} from './sign-in.js';
import {applyTheme, chooseTheme, savedTheme} from './theme.js';

/** A route this page can return to after sign-in: a fragment path, nothing that could leave the page. */
const routePattern = /^#\/[\w\-./]*$/;

/**
 * Starts the dashboard. `context` carries everything that is not a module: the document, fetch, the
 * location and history. Handlers are in place before the first await, so the page works while the
 * server is still answering.
 *
 * Today's mode (no accounts) is the report page alone. In accounts mode the top bar also holds the
 * account, and a signed-out visitor sees the sign-in panel beside the sample report.
 */
export async function start(context) {
  const {document, fetch, location, history, storage, download} = context;
  const {byId, h, notice} = dom(document);
  const report = createReport({document, fetch});
  const methods = await fetch('/v1/auth/methods').then(response => response.ok ? response.json() : {}, () => ({}));
  if (methods.password !== true) {
    await report.sessionProjects(methods).catch(() => {});
    return;
  }

  applyTheme(document, savedTheme(storage));
  const call = api(fetch);
  let person = null;
  /** The page a signed-out visitor asked for, so signing in can return to it. */
  let wanted = null;

  const accountLink = new URLSearchParams(location.search).get('link');
  /** The code of the invitation the address names, if it is one. */
  const invitationIn = hash => /^#\/join\/(join-[A-Za-z0-9-]{8,40})$/.exec(hash)?.[1] ?? null;
  const signIn = createSignIn({
    document, fetch, methods, go: url => location.assign(url),
    returnTo: () => wanted && routePattern.test(wanted) ? wanted : null,
    // Also the invitation of the page the visitor came from, so a provider sign-in always starts on the server and never puts the code in a link.
    invitation: () => invitationIn(location.hash) ?? invitationIn(wanted ?? ''),
    async signedIn(organization) {
      await refresh();
      if (person) signIn.clear();
      let target = wanted && routePattern.test(wanted) ? wanted : '#/';
      if (organization?.address) {
        // The sign-up used an invitation, so the person is in already; the page asked for was the invitation itself.
        arrived.address = organization.address;
        arrived.notes.push(notice('ok', 'You joined the organization ' + organization.name + '.'));
        target = '#/org/' + organization.address;
      }
      wanted = null;
      if (location.hash === target) route();
      else location.hash = target;
      report.sessionProjects(methods, false).catch(() => {});
    },
  });
  const go = (target, again = false) => {
    if (location.hash === target) {
      // Same address, new content: the page has to be read again.
      if (again) desked = null;
      route();
    } else location.hash = target;
  };
  const directory = createDirectory({document, fetch, storage, go});
  const people = createPeople({document, fetch, go});
  const access = createAccess({document, fetch, go});
  const activity = createActivity({document, fetch, download});
  const join = createJoin({
    document, fetch,
    joined(organization, now) {
      arrived.address = organization.address;
      arrived.notes.push(now ? notice('ok', 'You joined the organization ' + organization.name + '.')
        : notice('info', 'You are in ' + organization.name + ' already, so your role stays as it was.'));
      go('#/org/' + organization.address, true);
    },
  });
  const account = createAccount({
    document, fetch, methods, storage,
    chooseTheme: choice => chooseTheme({document, storage}, choice),
    async left() {
      await refresh();
      location.hash = '#/';
    },
    changed: () => refresh(false),
    go: url => location.assign(url),
  });

  /** Whether the last check of the sign-in failed for a reason other than being signed out. */
  let unreachable = false;

  async function refresh(repaint = true) {
    const was = person;
    unreachable = false;
    desked = null;
    person = await call('GET', '/v1/me').catch(error => {
      unreachable = error?.status !== 401;
      return null;
    });
    paint();
    // A person who just became signed out needs a fresh sign-in panel: it was emptied when they signed in.
    // Focusing it also brings it into view, so the page is not left scrolled below it.
    if (was && !person) signIn.show(unreachable ? 'unavailable' : null, true);
    if (repaint) route();
  }

  /** The top bar's account area: who is signed in and how to leave, or how to sign in. */
  function paint() {
    const nav = byId('account-nav');
    nav.hidden = false;
    nav.replaceChildren(...(person ? [
      h('a', {href: '#/'}, 'Directory'),
      h('a', {className: 'who', href: '#/account'}, h('span', {className: 'mark', 'aria-hidden': 'true'}, '●'),
        h('span', {className: 'sr'}, 'Signed in as '), person.name || person.email || 'Signed in'),
      h('form', {method: 'post', action: '/auth/logout'}, h('button', {className: 'secondary', type: 'submit'}, 'Sign out')),
    ] : [
      h('a', {className: 'primary', href: '#/sign-in'}, 'Sign in'),
    ]));
    byId('sign-in').hidden = Boolean(person);
    // The sample and the connect link belong to the signed-out page; a signed-in person has the directory.
    for (const id of ['sample', 'connect-link']) byId(id).hidden = Boolean(person);
  }

  /** A signed-out visitor's request for a page other than the entry and the sign-in panel is kept for after sign-in. */
  function remember() {
    const here = location.hash;
    if (!person && here !== '' && here !== '#/' && here !== '#/sign-in') wanted = here;
  }

  let open = false;
  /** The address the directory shows now, so a repeated route does not reload it. */
  let desked = null;
  /** The invitation page shown now, so a repeated route does not ask the server again. */
  let joining = null;
  /** What a provider sign-in with an invitation said, told once on the first directory page. */
  const arrived = {address: null, notes: []};
  /** The project whose report is open, so a repeated route does not reload it. */
  let evidence = null;
  /** The result of a provider link attempt, said once when the panel first opens. */
  let linkResult = accountLink;

  /** What the address asks a signed-in person to see: the account, the old report page, a project's evidence, or the directory. */
  function view() {
    const here = location.hash;
    const invitation = invitationIn(here);
    if (invitation || /^#\/join\//.test(here)) return {name: 'join', code: invitation ?? ''};
    if (!person) return {name: 'entry'};
    if (here === '#/account') return {name: 'account'};
    if (here === '#/report') return {name: 'report'};
    const project = /^#\/project\/([\w.-]+)$/.exec(here);
    if (project) return {name: 'evidence', project: project[1]};
    const seen = /^#\/project\/([\w.-]+)\/access$/.exec(here);
    if (seen) return {name: 'desk', access: seen[1]};
    const ledger = /^#\/project\/([\w.-]+)\/activity$/.exec(here);
    if (ledger) return {name: 'desk', activity: ledger[1]};
    const crowd = /^#\/org\/([a-z0-9._-]+)\/people$/.exec(here);
    if (crowd) return {name: 'desk', people: crowd[1]};
    const record = /^#\/org\/([a-z0-9._-]+)\/activity$/.exec(here);
    if (record) return {name: 'desk', record: record[1]};
    return {name: 'desk', organization: /^#\/org\/([a-z0-9._-]+)$/.exec(here)?.[1] ?? null};
  }

  /** The tabs inside a project: where you are is marked with `aria-current`. */
  function paintProject(project, tab = '') {
    const nav = byId('project-nav');
    nav.hidden = !project;
    nav.replaceChildren(...(project ? [['Evidence', ''], ['Activity', '/activity'], ['Access', '/access']].map(([text, path]) =>
      h('a', {href: '#/project/' + project + path, ...(path === tab ? {'aria-current': 'page'} : {})}, text)) : []));
  }

  /** Shows the page the address asks for and hides the others. */
  function route() {
    const here = location.hash;
    const {name, project, organization, people: crowd, access: seen, activity: ledger, record, code} = view();
    const showReport = name === 'entry' || name === 'report' || name === 'evidence';
    byId('entry').hidden = !(showReport || (name === 'join' && !person));
    byId('intro').hidden = name === 'join';
    byId('join').hidden = name !== 'join';
    byId('reports').hidden = !showReport;
    byId('connection').hidden = !(name === 'entry' || name === 'report');
    byId('account').hidden = name !== 'account';
    byId('desk').hidden = name !== 'desk';
    paintProject(name === 'evidence' ? project : seen ?? ledger, seen ? '/access' : ledger ? '/activity' : '');
    if (name === 'account' && !open) {
      account.show(linkResult);
      linkResult = null;
    } else remember();
    open = name === 'account';
    if (name === 'desk' && desked !== here) (ledger ? activity.show(ledger) : record ? activity.showOrganization(record) : seen ? access.show(seen) : crowd ? people.show(crowd) : directory.show(organization ?? arrived.address, arrived.notes.splice(0)));
    desked = name === 'desk' ? here : null;
    if (name === 'join' && joining !== here + Boolean(person)) {
      join.show(code, Boolean(person));
      // A signed-out visitor's sign-in panel must know the invitation, so it is drawn again for it.
      if (!person && code) signIn.show(null);
    }
    joining = name === 'join' ? here + Boolean(person) : null;
    if (name === 'evidence' && evidence !== project) report.openProject(project);
    evidence = name === 'evidence' ? project : null;
  }

  const params = new URLSearchParams(location.search);
  const reason = params.get('sign-in');
  const joined = params.get('joined');
  if (joined && /^[a-z0-9._-]{1,100}$/.test(joined)) {
    arrived.address = joined;
    arrived.notes.push(notice('ok', 'You joined the organization ' + joined + '.'));
  } else if (params.get('invitation') === 'invalid') {
    arrived.notes.push(notice('error', 'That invitation could not be used. It may have expired, been used up or been withdrawn. Ask for a new one.'));
  }
  if (reason || accountLink || joined || params.has('invitation')) history.replaceState(null, '', location.pathname + location.hash);
  await refresh(false);
  if (person && accountLink) location.hash = '#/account';
  if (!person) {
    // Before the panel is drawn, so its provider link can come back to the page that was asked for.
    remember();
    signIn.show(unreachable ? 'unavailable' : reason);
  } else report.sessionProjects(methods, false).catch(() => {});
  route();

  context.onHashChange?.(() => {
    if (location.hash === '#/sign-in' && !person) signIn.focus();
    route();
  });
}
