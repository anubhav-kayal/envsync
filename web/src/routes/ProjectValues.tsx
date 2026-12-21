import {useState} from 'react';
import {Button} from '../components/Button';
import {Empty} from '../components/Empty';
import {Choices, Field} from '../components/Field';
import {ConfirmSheet} from '../components/ConfirmSheet';
import {SheetForm} from '../components/SheetForm';
import {useToast} from '../components/Toast';
import {ago} from '../readiness';
import {hrefFor} from '../router';
import {useServices} from '../services';
import type {Report, StoredEnvironment} from '../types';
import {StoredValues} from './StoredValues';

const usual = [{value: 'development', label: 'development'}, {value: 'staging', label: 'staging'}, {value: 'production', label: 'production'}];
type Sheet = {kind: 'make'} | {kind: 'usual'} | {kind: 'rename' | 'delete' | 'targets'; env: StoredEnvironment} | null;
export interface ReportedTarget {target: string; scope: string | null}

/** The component/environment targets the latest report checked, each with the scope it was checked in. */
export function reportedTargets(report: Report): ReportedTarget[] {
  const found = new Map<string, string | null>();
  for (const check of report.checks) if (!found.has(check.target) || (found.get(check.target) === null && check.scope)) found.set(check.target, check.scope ?? null);
  return [...found].map(([target, scope]) => ({target, scope})).sort((a, b) => a.target.localeCompare(b.target));
}

/**
 * The environments the vault holds for a project, and the controls to make, rename and delete them, each in a sheet.
 * Maintainers and above change them; everyone who can open the project sees the names and counts, never a value.
 * A project with none starts from the usual three, ticked and optional.
 */
export function ProjectValues({project, environments, selected, canWrite, onChanged, reported = []}: {project: string; environments: StoredEnvironment[]; reported?: ReportedTarget[]; selected: string | null; canWrite: boolean; onChanged: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const base = '/v1/projects/' + encodeURIComponent(project) + '/environments';
  const [sheet, setSheet] = useState<Sheet>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [chosen, setChosen] = useState(usual.map(item => item.value));
  const [targets, setTargets] = useState<string[]>([]);
  const open = (next: Sheet, text = '') => { setName(text); setSlug(''); setTargets(next && 'env' in next ? next.env.targets : []); setSheet(next); };
  const scopes = new Set(targets.map(target => reported.find(item => item.target === target)?.scope).filter(Boolean));
  const options = reported.map(item => {
    const holder = environments.find(env => env.targets.includes(item.target) && env.slug !== (sheet && 'env' in sheet ? sheet.env.slug : ''));
    return {value: item.target, label: item.target, note: holder ? 'Used by ' + holder.slug : item.scope ? 'Scope ' + item.scope : undefined};
  });
  const picker = reported.length ? (
    <Choices legend="Targets" options={options} chosen={targets} onChange={setTargets}
      hint={scopes.size > 1 ? 'Different scopes: these targets read different places, so a separate environment for each may fit better.' : 'The targets of the latest report whose values this environment holds. They decide what the Variables tab shows as stored.'} />
  ) : null;
  const close = () => setSheet(null);
  const done = (message: string) => { close(); onChanged(); toast({message}); };
  const chosenEnv = environments.find(env => env.slug === selected);
  const add = canWrite ? <Button variant="primary" onClick={() => open({kind: 'make'})}>New environment</Button> : null;
  return (
    <section className="stored" aria-label="Stored environments">
      <div className="stored-head"><p className="section-note">{environments.length} of 20 environments. Each keeps its own names and values.</p>{environments.length ? add : null}</div>
      {environments.length ? (
        <ul className="card envlist">
          {environments.map(env => (
            <li key={env.slug} className="envrow">
              <span className="who"><a href={hrefFor('project', project, 'values', env.slug)} aria-current={env.slug === selected ? 'true' : undefined}><b>{env.name}</b></a><code>{env.slug}</code></span>
              <span className="muted">{env.keys} {env.keys === 1 ? 'name' : 'names'} · saved {ago(env.updatedAt)}{env.targets.length ? ' · targets ' + env.targets.join(', ') : ''}</span>
              {canWrite ? <span className="rowx">
                {reported.length || env.targets.length ? <Button small variant="ghost" aria-label={'Targets of ' + env.name} onClick={() => open({kind: 'targets', env})}>Targets</Button> : null}
                <Button small variant="ghost" aria-label={'Rename ' + env.name} onClick={() => open({kind: 'rename', env}, env.name)}>Rename</Button>
                <Button small variant="danger" aria-label={'Delete ' + env.name} onClick={() => open({kind: 'delete', env})}>Delete</Button>
              </span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No environments yet" action={canWrite ? <Button variant="primary" onClick={() => open({kind: 'usual'})}>Set up environments</Button> : undefined}>
          {canWrite ? 'Start from development, staging and production, or make your own.' : 'A maintainer can set up the environments that keep the values.'}
        </Empty>
      )}
      <SheetForm open={sheet?.kind === 'make'} title="New environment" purpose="A place for one set of names and values, such as qa or eu-west." submit="Make environment" busy="Making…"
        onClose={close} onDone={() => done('Environment made.')} run={async () => { await call('POST', base, {name, ...(slug.trim() && {slug: slug.trim()}), ...(targets.length && {targets})}); }}>
        <Field label="Name" name="name" required autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
        <Field label="Address" name="slug" autoComplete="off" spellCheck={false} value={slug} onChange={event => setSlug(event.target.value)} hint="Lower-case letters, digits and hyphens. Made from the name when empty; it cannot change later." />
        {picker}
      </SheetForm>
      <SheetForm open={sheet?.kind === 'usual'} title="Set up environments" purpose="Untick any you do not need. You can make more later." submit="Make environments" busy="Making…"
        onClose={close} onDone={() => done('Environments made.')} run={async () => { for (const item of usual) if (chosen.includes(item.value)) await call('POST', base, {name: item.label}); }}>
        <Choices legend="Environments" options={usual} chosen={chosen} onChange={setChosen} />
      </SheetForm>
      <SheetForm open={sheet?.kind === 'rename'} title={'Rename ' + (sheet?.kind === 'rename' ? sheet.env.name : '')} purpose="The address and the values stay as they are." submit="Rename" busy="Renaming…"
        onClose={close} onDone={() => done('Environment renamed.')} run={async () => { if (sheet?.kind === 'rename') await call('PATCH', base + '/' + sheet.env.slug, {name}); }}>
        <Field label="Name" name="name" required autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
      </SheetForm>
      <SheetForm open={sheet?.kind === 'targets'} title={'Targets of ' + (sheet?.kind === 'targets' ? sheet.env.name : '')} purpose="The values stay as they are." submit="Save targets" busy="Saving…"
        onClose={close} onDone={() => done('Targets saved.')} run={async () => { if (sheet?.kind === 'targets') await call('PATCH', base + '/' + sheet.env.slug, {targets}); }}>
        {picker}
      </SheetForm>
      <ConfirmSheet open={sheet?.kind === 'delete'} name={sheet?.kind === 'delete' ? sheet.env.name : ''}
        consequence="Its names and values are deleted for good, and so is every pending edit to it. Restore from a backup is the only way back."
        run={async () => { if (sheet?.kind === 'delete') await call('DELETE', base + '/' + sheet.env.slug); }} onClose={close} onDone={() => done('Environment deleted.')} />
      {chosenEnv ? <StoredValues key={chosenEnv.slug} project={project} env={chosenEnv} canWrite={canWrite} onSaved={onChanged} /> : null}
    </section>
  );
}
