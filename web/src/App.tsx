import type {ReactNode} from 'react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Shell} from './components/Shell';
import type {Crumb} from './components/Shell';
import {ToastProvider, useToast} from './components/Toast';
import {applyTheme, savedTheme} from './components/ThemeControl';
import {createCall} from './api';
import type {Fetch} from './api';
import {hrefFor, matchRoute, navigate, useRoute} from './router';
import {Account} from './routes/Account';
import {Find} from './routes/Find';
import {Directory} from './routes/Directory';
import {Join} from './routes/Join';
import {OpenHandoff} from './routes/OpenHandoff';
import {OrgActivity} from './routes/OrgActivity';
import {Project, tabs} from './routes/Project';
import type {Tab} from './routes/Project';
import {Pending} from './routes/Pending';
import {People} from './routes/People';
import {ReauthProvider} from './routes/Reauth';
import {Report} from './routes/Report';
import {Landing} from './routes/Landing';
import {SignIn} from './routes/SignIn';
import type {Joined} from './routes/SignInForms';
import {ServicesProvider, browserStorage, useServices} from './services';
import {useProjectCrumbs} from './projectCrumbs';
import type {FindAnswer, Me, Methods, Organization, ProjectRecord} from './types';

/** A route this page can return to after sign-in: a fragment path, nothing that could leave the page. */
export const routePattern = /^#\/(?!handoff\/)[\w\-./]*$/;
/** The code of the invitation an address names, if it is one. */
const invitationIn = (hash: string): string | null => /^#\/join\/(join-[A-Za-z0-9-]{8,40})$/.exec(hash)?.[1] ?? null;

interface Boot {
  methods: Methods;
  person: Me | null;
  /** The sign-in could not be checked, for a reason other than being signed out. */
  unreachable: boolean;
}

/** What the address said when the page opened: a provider redirect leaves its result in the query. */
function arrival(search: string) {
  const params = new URLSearchParams(search);
  return {reason: params.get('sign-in'), link: params.get('link'), joined: params.get('joined'), invitation: params.get('invitation'), second: params.get('second-step')};
}

function Signed({boot, refresh, arrived}: {boot: Boot; refresh: () => Promise<Me | null>; arrived: ReturnType<typeof arrival>}) {
  const {person, methods} = boot;
  const {segments, query} = useRoute();
  const toast = useToast();
  const [organization, setOrganization] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [located, setLocated] = useState<ProjectRecord | null>(null);
  /** The page a signed-out visitor asked for, so signing in can return to it. */
  const wanted = useRef<string | null>(null);
  const hash = '#/' + segments.map(encodeURIComponent).join('/');
  const told = useRef(false);

  useEffect(() => {
    if (told.current) return;
    told.current = true;
    if (arrived.joined && /^[a-z0-9._-]{1,100}$/.test(arrived.joined)) {
      toast({message: 'You joined the organization ' + arrived.joined + '.'});
      navigate(hrefFor('org', arrived.joined));
    } else if (arrived.invitation === 'invalid') {
      toast({kind: 'miss', message: 'That invitation could not be used. It may have expired, been used up or been withdrawn. Ask for a new one.'});
    }
    if (person && arrived.link) navigate('#/account');
  }, [arrived, person, toast]);

  // Landing straight on a project or page, the breadcrumb still names the organization the person works in.
  const {call, storage} = useServices();
  useEffect(() => {
    if (!person || organizations.length) return;
    let current = true;
    call<{items: Organization[]}>('GET', '/v1/organizations').then(({items}) => {
      if (current) setOrganizations(items);
      const last = storage.read('envsync-organization');
      const chosen = items.find(item => item.address === last) ?? items[0];
      if (current && chosen) setOrganization(previous => previous ?? chosen.name);
    }, () => {});
    return () => { current = false; };
  }, [person, organizations.length, call, storage]);

  if (!person && hash !== '#/' && hash !== '#/sign-in' && hash !== '#/get-started' && hash !== '#/report' && !hash.startsWith('#/handoff/')) wanted.current = hash;
  // The bare address is the product page: a visitor who goes there on purpose has left the deep link behind.
  if (!person && hash === '#/') wanted.current = null;
  const target = wanted.current && routePattern.test(wanted.current) ? wanted.current : null;
  const signedIn = async (joined?: Joined) => {
    await refresh();
    const next = joined?.address ? hrefFor('org', joined.address) : target ?? '#/';
    if (joined?.address) toast({message: 'You joined the organization ' + (joined.name ?? joined.address) + '.'});
    if (joined?.recoveryLeft !== undefined) toast({kind: joined.recoveryLeft <= 2 ? 'miss' : 'stored', message: 'You signed in with a recovery code. ' + joined.recoveryLeft + (joined.recoveryLeft === 1 ? ' recovery code is' : ' recovery codes are') + ' left.'});
    wanted.current = null;
    navigate(next);
  };
  const join = matchRoute(segments, 'join', ':code');
  const handoff = matchRoute(segments, 'handoff', ':token', ':key');
  const here = useProjectCrumbs(located?.id === segments[1] && segments[0] === 'project' ? located : null, organizations);

  const lookup = useCallback((text: string) => call<FindAnswer>('GET', '/v1/find?q=' + encodeURIComponent(text)), [call]);

  const frame = (crumbs: Crumb[], body: ReactNode) => (
    <Shell crumbs={crumbs} user={person ? person.name || person.email || 'Signed in' : undefined} accountHref={person ? '#/account' : undefined} signOut={Boolean(person)}
      onFind={query => navigate(hrefFor('find') + '?q=' + encodeURIComponent(query))} findHref={hrefFor('find')} lookup={lookup}>{body}</Shell>
  );

  if (join || /^#\/join\//.test(hash)) {
    const code = join?.code ?? '';
    if (person) return frame([{label: 'Invitation'}], (
      <Join code={code} signedIn returnTo={null} onSignedIn={signedIn} joined={(org, now) => {
        toast(now ? {message: 'You joined the organization ' + org.name + '.'} : {kind: 'stored', message: 'You are in ' + org.name + ' already, so your role stays as it was.'});
        navigate(hrefFor('org', org.address));
      }} />));
    return <Join code={code} signedIn={false} returnTo={hash} onSignedIn={signedIn} joined={() => {}} />;
  }
  // Anyone with a handoff link may open it, signed in or not.
  if (segments[0] === 'handoff') {
    const page = handoff && /^hand-[A-Za-z0-9_-]{22}$/.test(handoff.token ?? '') && /^[A-Za-z0-9_-]{43}$/.test(handoff.key ?? '')
      ? <OpenHandoff key={handoff.token} token={handoff.token ?? ''} secret={handoff.key ?? ''} />
      : <Pending title="Handoff" headline="This is not a handoff link">Check that the whole link was copied, including everything after the # sign, or ask the sender for a new one.</Pending>;
    return person ? frame([{label: 'Handoff'}], page) : <Shell crumbs={[{label: 'Handoff'}]}>{page}</Shell>;
  }
  if (!person) {
    if (hash === '#/report') return frame([{label: 'Sample report'}], <Report />);
    const reason = boot.unreachable ? 'unavailable' : arrived.second ? 'second-step' : arrived.reason;
    // The product page greets a visitor at the bare address, unless something needs saying or the operator turned it off.
    if (segments.length === 0 && methods.landing !== false && !reason && !target) return <Landing signupOpen={methods.signup === 'open'} />;
    return <SignIn key={hash} reason={reason} returnTo={target} invitation={invitationIn(target ?? '')} start={matchRoute(segments, 'get-started') ? 'register' : undefined} onSignedIn={signedIn} />;
  }
  const crumbsFor = (label: string): Crumb[] => [{label: organization ?? 'Directory', href: '#/'}, {label}];
  const org = matchRoute(segments, 'org', ':address');
  const [, projectId, projectTab, projectKey] = segments[0] === 'project' ? segments : [];
  const tab: Tab = (tabs as readonly string[]).includes(projectTab ?? '') ? projectTab as Tab : 'variables';
  const people = matchRoute(segments, 'org', ':address', 'people');
  const record = matchRoute(segments, 'org', ':address', 'activity');
  if (people) return frame(crumbsFor('People'), <People address={people.address ?? ''} />);
  if (record) return frame(crumbsFor('Activity'), <OrgActivity address={record.address ?? ''} />);
  if (matchRoute(segments, 'account')) return frame(crumbsFor('Your account'), <Account result={arrived.link} />);
  if (matchRoute(segments, 'report')) return frame(crumbsFor('Report'), <Report />);
  if (projectId && segments.length <= 4) {
    return frame(here ?? crumbsFor(located?.id === projectId ? located.name : projectId), <Project key={projectId} id={projectId} tab={tab} explicit={Boolean(projectTab)} selected={projectKey ?? null} onRecord={setLocated}
      focus={query.get('action') && /^\d{1,9}$/.test(query.get('revision') ?? '') ? {action: query.get('action') ?? '', revision: query.get('revision') ?? '', environment: query.get('environment') ?? undefined} : null} />);
  }
  if (org || segments.length === 0 || matchRoute(segments, 'sign-in') || matchRoute(segments, 'get-started')) return frame([{label: organization ?? 'Directory'}], <Directory address={org?.address ?? null} onOrganization={setOrganization} />);
  if (segments[0] === 'find') return frame(crumbsFor('Find a variable'), <Find query={query.get('q') ?? ''} />);
  return frame(crumbsFor('Page not found'), <Pending title="Page not found" headline="Nothing lives at this address">Nothing lives at this address. Go back to the directory and choose a project from there.</Pending>);
}

/** Today's mode: the sample report and the connect form, as before, restyled. */
function Today() {
  return (
    <Shell crumbs={[{label: 'Sample report'}]}>
      <Report />
    </Shell>
  );
}

/**
 * The new dashboard. It asks the server which sign-in methods exist. Without accounts it is the report page alone;
 * with accounts a signed-out visitor sees the sign-in, an invitation page or the sample, and a signed-in person
 * the directory, the account and project reports. Pages not rebuilt yet point to the current dashboard.
 */
/** One function for the page's life: a new one on every render would restart the sign-in check each time. */
const browserFetch: Fetch = (input, init) => window.fetch(input, init);

export function App({fetch = browserFetch}: {fetch?: Fetch}) {
  const [boot, setBoot] = useState<Boot | null>(null);
  const arrived = useMemo(() => arrival(window.location.search), []);
  const call = useMemo(() => createCall(fetch), [fetch]);
  useEffect(() => applyTheme(savedTheme()), []);

  const read = useCallback(async (): Promise<Me | null> => {
    let unreachable = false;
    const person = await call<Me>('GET', '/v1/me').catch(error => {
      unreachable = (error as {status?: number})?.status !== 401;
      return null;
    });
    setBoot(current => current && {...current, person, unreachable});
    return person;
  }, [call]);

  useEffect(() => {
    let current = true;
    (async () => {
      const methods: Methods = await fetch('/v1/auth/methods').then(response => response.ok ? response.json() as Promise<Methods> : {}, () => ({}));
      if (methods.password !== true) {
        if (current) setBoot({methods, person: null, unreachable: false});
        return;
      }
      let unreachable = false;
      const person = await call<Me>('GET', '/v1/me').catch(error => {
        unreachable = (error as {status?: number})?.status !== 401;
        return null;
      });
      if (!current) return;
      if (Object.values(arrived).some(Boolean)) window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      setBoot({methods, person, unreachable});
    })();
    return () => { current = false; };
  }, [fetch, call, arrived]);

  if (!boot) return <p className="boot muted" role="status">Loading…</p>;
  return (
    <ServicesProvider fetch={fetch} methods={boot.methods} storage={browserStorage} person={boot.person} refresh={read}>
      <ToastProvider>
        {boot.methods.password === true
          ? <ReauthProvider hasPassword={boot.person?.hasPassword ?? false}><Signed boot={boot} refresh={read} arrived={arrived} /></ReauthProvider>
          : <Today />}
      </ToastProvider>
    </ServicesProvider>
  );
}

