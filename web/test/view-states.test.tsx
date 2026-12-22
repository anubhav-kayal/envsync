import {cleanup, render, screen, waitFor} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToastProvider} from '../src/components/Toast';
import {Account} from '../src/routes/Account';
import {Directory} from '../src/routes/Directory';
import {Find} from '../src/routes/Find';
import {Handoffs} from '../src/routes/Handoffs';
import {Join} from '../src/routes/Join';
import {OpenHandoff} from '../src/routes/OpenHandoff';
import {OrgActivity} from '../src/routes/OrgActivity';
import {People} from '../src/routes/People';
import {Project} from '../src/routes/Project';
import type {Tab} from '../src/routes/Project';
import {ReauthProvider} from '../src/routes/Reauth';
import {acme, directoryServer} from '../test-support/directory';
import {ann, fakeServer, problem, withServices} from '../test-support/fake';
import {peopleServer} from '../test-support/people';
import {projectServer} from '../test-support/project';

const failedTitle = 'The server could not complete this request.';
const deniedTitle = 'You do not have permission to do this';
const failed = () => problem(500, failedTitle, 'internal');
const denied = () => problem(403, deniedTitle, 'forbidden');

/** One view in its three plain states: nothing there yet, a request that failed, and a request that was refused. */
interface View {
  name: string;
  /** Draws the view on a server that answers these routes in place of its usual ones. */
  show: (routes: Record<string, unknown>) => void;
  /** The routes that leave the view with nothing to list, and the words that say so. */
  empty: Record<string, unknown>;
  said: RegExp;
  /** The route whose failure or refusal the view must report. */
  route: string;
  /** An answer of "there is no such thing" is itself said as a problem, as for an invitation that cannot be used. */
  emptyIsProblem?: boolean;
}

async function check(view: View) {
  view.show(view.empty);
  const said = await screen.findByText(view.said);
  if (['access', 'invitations', 'handoffs'].includes(view.name)) assert.ok(said.closest('.empty'), view.name + ': the empty state is the Empty component');
  if (!view.emptyIsProblem) assert.equal(screen.queryAllByRole('alert').length, 0, view.name + ': empty is not an error');
  cleanup();
  for (const [kind, answer, title] of [['failed', failed, failedTitle], ['denied', denied, deniedTitle]] as const) {
    view.show({[view.route]: answer});
    const alert = await screen.findByRole('alert');
    assert.match(alert.textContent ?? '', /Problem\./, view.name + ' ' + kind + ' has its word');
    assert.ok((alert.textContent ?? '').includes(title.replace(/\.$/, '')), view.name + ' ' + kind + ' says what the server said: ' + alert.textContent);
    assert.equal(screen.queryAllByText(view.said).length, 0, view.name + ' ' + kind + ' is not shown as empty');
    await waitFor(() => assert.equal(screen.queryAllByText('Loading…').length, 0, view.name + ' ' + kind + ' is not left loading'));
    cleanup();
  }
}

const inProject = (tab: Tab) => (routes: Record<string, unknown>) =>
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Project id="billing" tab={tab} selected={null} /></ReauthProvider></ToastProvider>, {fetch: projectServer(routes).fetch}));
const noScans = {'GET /v1/projects/billing/scans': {items: []}};
const environments = 'GET /v1/projects/billing/environments';
const activity = 'GET /v1/projects/billing/activity?limit=50';
const noPeople = {'GET /v1/projects/billing/keys': {items: []}, 'GET /v1/organizations/o1/workspaces': {items: []}, 'GET /v1/organizations/o1/members': {items: []}, 'GET /v1/workspaces/w1/members': {items: []}, 'GET /v1/projects/billing/people': {items: []}};
const handoffs = (routes: Record<string, unknown>) =>
  render(withServices(<ToastProvider><ReauthProvider hasPassword><Handoffs /></ReauthProvider></ToastProvider>, {fetch: fakeServer({'GET /v1/me/handoffs': {items: []}, ...routes}).fetch}));
const handoffRoutes = (routes: Record<string, unknown>) => ({'POST /v1/handoffs/status': {state: 'ready', expiresAt: '2026-12-21T19:00:00Z', singleOpen: true}, ...routes});

const views: View[] = [
  {name: 'directory', route: 'GET /v1/organizations', said: /No workspace you can open yet/,
    show: routes => render(withServices(<ToastProvider><Directory address="acme" /></ToastProvider>, {fetch: directoryServer(routes).fetch})),
    empty: {'GET /v1/organizations/o1/workspaces': {items: []}}},
  {name: 'evidence', route: 'GET /v1/projects/billing/scans', said: /There is no scan to show evidence from yet/, show: inProject('evidence'), empty: noScans},
  {name: 'variables', route: 'GET /v1/projects/billing/variables', said: /No variables yet/, show: inProject('variables'),
    empty: {...noScans, 'GET /v1/projects/billing/variables': {scan: null, environments: [], olderCli: false, total: 0, items: []}}},
  {name: 'values', route: environments, said: /No environments yet/, show: inProject('values'), empty: {[environments]: {items: []}}},
  {name: 'releases', route: 'GET /v1/projects/billing/scans', said: /No scan has been published/, show: inProject('releases'), empty: noScans},
  {name: 'project activity', route: activity, said: /No activity matches these filters/, show: inProject('activity'), empty: {[activity]: {items: [], next: null}}},
  {name: 'access', route: 'GET /v1/projects/billing/people', said: /Nobody reaches this project yet/, show: routes => inProject('access')({...noPeople, ...routes}), empty: {}},
  {name: 'find', route: 'GET /v1/find?q=DATABASE', said: /No project has a name like DATABASE/,
    show: routes => render(withServices(<Find query="DATABASE" />, {fetch: fakeServer(routes).fetch})), empty: {'GET /v1/find?q=DATABASE': {items: [], truncated: false}}},
  {name: 'account', route: 'GET /v1/me', said: /No handoffs yet/,
    show: routes => render(withServices(<ToastProvider><Account /></ToastProvider>, {fetch: fakeServer({'GET /v1/me': ann, 'GET /v1/me/sessions': {items: []}, 'GET /v1/me/keys': {items: []}, 'GET /v1/me/handoffs': {items: []}, ...routes}).fetch})),
    empty: {}},
  {name: 'people', route: 'GET /v1/organizations/o1/members', said: /Nobody else is here yet/,
    show: routes => render(withServices(<ToastProvider><ReauthProvider hasPassword><People address="acme" /></ReauthProvider></ToastProvider>, {fetch: peopleServer(routes).fetch})),
    empty: {'GET /v1/organizations/o1/members': {items: []}}},
  {name: 'invitations', route: 'GET /v1/organizations/o1/invitations', said: /No invitations yet/,
    show: routes => render(withServices(<ToastProvider><ReauthProvider hasPassword><People address="acme" /></ReauthProvider></ToastProvider>, {fetch: peopleServer(routes).fetch})),
    empty: {'GET /v1/organizations/o1/invitations': {items: []}}},
  {name: 'organization activity', route: 'GET /v1/organizations/o1/activity?limit=50', said: /No activity matches these filters/,
    show: routes => render(withServices(<OrgActivity address="acme" />, {fetch: fakeServer({'GET /v1/organizations': {items: [acme]}, ...routes}).fetch})),
    empty: {'GET /v1/organizations/o1/activity?limit=50': {items: [], next: null}}},
  {name: 'invitation', emptyIsProblem: true, route: 'POST /v1/invitations/preview', said: /This invitation cannot be used/,
    show: routes => render(withServices(<Join code="join-abcd-efgh-ijkl-mnop" signedIn={false} returnTo={null} onSignedIn={async () => {}} joined={() => {}} />, {fetch: fakeServer(routes).fetch})),
    empty: {'POST /v1/invitations/preview': () => problem(404, 'Not found.', 'not_found')}},
  {name: 'handoff', route: 'POST /v1/handoffs/status', said: /No handoff has this link/,
    show: routes => render(withServices(<OpenHandoff token={'hand-' + 'Q'.repeat(22)} secret={'S'.repeat(43)} />, {fetch: fakeServer(handoffRoutes(routes)).fetch})),
    empty: {'POST /v1/handoffs/status': () => problem(404, 'Not found.', 'handoff_unknown')}},
  {name: 'handoffs', route: 'GET /v1/me/handoffs', said: /No handoffs yet/, show: handoffs, empty: {}},
];

for (const view of views) test('the ' + view.name + ' view has an empty, a failed and a denied state, each in words', () => check(view));
