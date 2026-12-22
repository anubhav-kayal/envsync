import type {ReactNode} from 'react';
import {ButtonLink} from '../components/Button';
import {ThemeControl} from '../components/ThemeControl';
import {HandoffPreview, HeroCheck, MatrixPreview, Terminal, VaultPreview} from './LandingParts';

const repository = 'https://github.com/anubhav-kayal/envsync';

/** The page sections, in order. The address bar holds the dashboard's routes, so the menu scrolls instead of linking. */
const sections = [
  {id: 'how', label: 'How it works'},
  {id: 'environments', label: 'Environments'},
  {id: 'vault', label: 'Vault'},
  {id: 'security', label: 'Security'},
] as const;

type TerminalLine = {text: string; tone?: 'miss' | 'ok' | 'dim'};

/** What the CLI prints for the page's examples, as lines. web/test/landing.test.tsx runs the CLI's own formatter on the same findings and holds these to it. */
export const checkLines: TerminalLine[] = [
  {text: 'checks (2)', tone: 'dim'},
  {text: '  DATABASE_URL  app/development  present'},
  {text: '    src/db.js:1:13'},
  {text: '  STRIPE_KEY    app/development  absent', tone: 'miss'},
  {text: '    src/db.js:2:8'},
];
export const findingLines: TerminalLine[] = [
  {text: 'findings (1)', tone: 'dim'},
  {text: '  missing-required  STRIPE_KEY  app/development', tone: 'miss'},
  {text: '    src/db.js:2:8'},
];
export const guardLines: TerminalLine[] = [
  {text: 'findings (1)', tone: 'dim'},
  {text: '  missing-required  PAYMENT_WEBHOOK_SECRET  billing/production', tone: 'miss'},
  {text: '    index.js:2:11'},
];

function scrollTo(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView?.({behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start'});
  target.focus({preventScroll: true});
}

function Brand() {
  return (
    <a className="brand" href="#/" aria-label="EnvSync home">
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7" fill="currentColor" /><rect x="6" y="8" width="12" height="2.6" rx="1.3" fill="var(--canvas)" /><rect x="6" y="13.4" width="7" height="2.6" rx="1.3" fill="var(--canvas)" /><circle cx="16.7" cy="14.7" r="1.7" fill="#0e9f6e" /></svg>
      EnvSync
    </a>
  );
}

/** A titled part of the page that the menu can move focus to. */
function Section({id, kicker, title, children, className}: {id: string; kicker?: string; title: string; children: ReactNode; className?: string}) {
  return (
    <section id={id} className={'l-section' + (className ? ' ' + className : '')} aria-labelledby={id + '-title'} tabIndex={-1}>
      {kicker ? <p className="kicker">{kicker}</p> : null}
      <h2 id={id + '-title'}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * What a signed-out visitor sees first: what EnvSync does, shown with the product's own pieces, then the way in.
 * Every claim on this page is something the code does today; the limits are stated next to the promises.
 */
export function Landing({signupOpen}: {signupOpen: boolean}) {
  return (
    <div className="landing">
      <a className="skip" href="#/" onClick={event => { event.preventDefault(); scrollTo('top'); }}>Skip to content</a>
      <header className="l-bar">
        <Brand />
        <nav aria-label="On this page" className="l-nav">
          {sections.map(section => <button key={section.id} type="button" onClick={() => scrollTo(section.id)}>{section.label}</button>)}
        </nav>
        <div className="l-actions">
          <ThemeControl />
          <ButtonLink variant="ghost" href="#/sign-in">Sign in</ButtonLink>
          <ButtonLink variant="primary" href="#/get-started">{signupOpen ? 'Get started' : 'Create an account'}</ButtonLink>
        </div>
      </header>

      <main>
        <section id="top" className="l-hero" aria-labelledby="hero-title" tabIndex={-1}>
          <div className="l-hero-copy">
            <h1 id="hero-title">Ship when every environment is ready.</h1>
            <p className="lede">EnvSync reads the variables your code uses, checks them against what each environment actually holds, and stops a deploy that would go out missing one.</p>
            <div className="l-cta">
              <ButtonLink variant="primary" href="#/get-started">{signupOpen ? 'Get started' : 'Create an account'}</ButtonLink>
              <ButtonLink href="#/report">See a sample report</ButtonLink>
            </div>
            <p className="l-fine">Self-hosted. Names, not values, unless you turn on the vault.</p>
          </div>
          <HeroCheck />
        </section>

        <section className="l-sources" aria-label="What EnvSync reads">
          <span className="label">Reads</span>
          <ul>
            {['JavaScript', 'TypeScript', 'Python', 'Docker Compose', 'Kubernetes', 'AWS Secrets Manager', 'OpenBao and Vault', 'Google Cloud', 'Azure']
              .map(source => <li key={source}>{source}</li>)}
          </ul>
        </section>

        <Section id="how" kicker="How it works" title="Three checks between a commit and a broken deploy.">
          <ol className="steps3">
            <li>
              <h3>Trace what your code reads</h3>
              <p>Every <code>process.env</code>, <code>import.meta.env</code> and Python lookup, with the file and line that reads it.</p>
              <Terminal title="In your repository" command="envsync doctor" lines={[
                {text: 'references (2)', tone: 'dim'},
                {text: '  DATABASE_URL  confirmed  src/db.js:1:13'},
                {text: '  STRIPE_KEY    confirmed  src/db.js:2:8'},
              ]} />
            </li>
            <li>
              <h3>Compare with what each environment holds</h3>
              <p>Inventories list the names in AWS, Kubernetes, OpenBao or the vault. Only names travel; values stay where they are.</p>
              <Terminal title="Against an inventory" command="envsync doctor --inventory inventory.json" lines={[...checkLines, ...findingLines]} />
            </li>
            <li>
              <h3>Guard the merge</h3>
              <p>In CI, Guard blocks a change that would ship a required variable that is not there, and names the file that needs it.</p>
              <Terminal title="In the pull request" command="envsync guard --base HEAD~1 --head HEAD --inventory inventory.json --block" lines={[...guardLines, {text: 'The output is shortened. The command exits with status 1.', tone: 'dim'}]} />
            </li>
          </ol>
        </Section>

        <Section id="environments" kicker="Environments" title="One row per variable. One column per environment." className="l-split">
          <div className="split-copy">
            <p>Every cell says what it is in a word: present, missing, differs, unknown or stored. An unknown always says why, so a stale inventory never passes for a present value.</p>
            <ul className="ticks">
              <li>Filter to what differs between staging and production</li>
              <li>See which file reads a variable before you rename it</li>
              <li>Find any variable across every project you can open</li>
            </ul>
          </div>
          <MatrixPreview />
        </Section>

        <Section id="vault" kicker="Vault" title="Keep the values too, when you want one place for them." className="l-split reverse">
          <div className="split-copy">
            <p>Turn on the vault and EnvSync stores values sealed with AES-256-GCM, under a key file that lives outside the database. Showing one asks for your second factor, and every read is recorded.</p>
            <ul className="ticks">
              <li>Edit, review and store changes together, with conflicts settled name by name</li>
              <li>Import a <code>.env</code> file, download one, or pull it in a job</li>
              <li>Run a process with the values it needs, checked against its contract first</li>
            </ul>
            <Terminal title="In a deploy job" command="envsync run --pull --address https://envsync.example.org --project billing --component web --environment production -- npm start" lines={[]} />
          </div>
          <VaultPreview />
        </Section>

        <Section id="handoff" kicker="Handoff" title="Send a secret once, without pasting it into chat." className="l-split">
          <div className="split-copy">
            <p>Your browser seals the text and puts the key after the <code>#</code> in the link, so the server only ever holds ciphertext. Links last from five minutes to a day, can open just once, and you can withdraw them.</p>
          </div>
          <HandoffPreview />
        </Section>

        <Section id="teams" kicker="For teams" title="Built for the people who deploy, and the ones who audit.">
          <ul className="grid6">
            <li><h3>Organizations and workspaces</h3><p>Group projects the way your teams are split, and restrict the ones that need it.</p></li>
            <li><h3>Roles per project</h3><p>Viewers see names, consumers read values, maintainers change them.</p></li>
            <li><h3>Passkeys and authenticator apps</h3><p>A second step at sign-in, and an organization rule that requires one.</p></li>
            <li><h3>Access keys for CI</h3><p>Personal or per project, never allowed more than the person who made them.</p></li>
            <li><h3>Activity you can export</h3><p>Who published, read, stored or removed what, and when, as a CSV.</p></li>
            <li><h3>Your servers</h3><p>One Node process and PostgreSQL, with Compose and Kubernetes files included.</p></li>
          </ul>
        </Section>

        <Section id="security" kicker="Security" title="What EnvSync promises, and what it does not." className="l-dark">
          <div className="promises">
            <ul>
              <li>Names and evidence only, unless an operator turns on the vault</li>
              <li>Stored values sealed with a key file kept apart from the database</li>
              <li>Row-level security for each project in PostgreSQL</li>
              <li>Reports, activity, metrics and logs never hold a value</li>
              <li>A handoff's key never reaches the server</li>
            </ul>
            <ul className="limits">
              <li>A fully compromised server can read the values it stores</li>
              <li>A lost key file loses the values it sealed, with no recovery</li>
              <li>This is an alpha: read the notes before you store real values</li>
            </ul>
          </div>
          <p><a className="l-link" href={repository + '/blob/main/SECURITY.md'} rel="noreferrer" target="_blank">Read the security notes</a></p>
        </Section>

        <section className="l-end" aria-labelledby="end-title">
          <h2 id="end-title">Know before you ship.</h2>
          <p>Start with the command line in one repository. Add the dashboard when your team wants to see every environment in one place.</p>
          <div className="l-cta">
            <ButtonLink variant="primary" href="#/get-started">{signupOpen ? 'Get started' : 'Create an account'}</ButtonLink>
            <ButtonLink href="#/sign-in">Sign in</ButtonLink>
          </div>
        </section>
      </main>

      <footer className="l-foot">
        <Brand />
        <span className="muted">Alpha · self-hosted</span>
        <nav aria-label="More about EnvSync">
          <a href={repository} rel="noreferrer" target="_blank">Source</a>
          <a href={repository + '/blob/main/docs/self-hosting.md'} rel="noreferrer" target="_blank">Self-hosting</a>
          <a href={repository + '/blob/main/SECURITY.md'} rel="noreferrer" target="_blank">Security</a>
        </nav>
      </footer>
    </div>
  );
}
