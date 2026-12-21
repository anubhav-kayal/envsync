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
import type {StoredEnvironment} from '../types';
import {StoredValues} from './StoredValues';

const usual = [{value: 'development', label: 'development'}, {value: 'staging', label: 'staging'}, {value: 'production', label: 'production'}];
type Sheet = {kind: 'make'} | {kind: 'usual'} | {kind: 'rename' | 'delete'; env: StoredEnvironment} | null;

/**
 * The environments the vault holds for a project, and the controls to make, rename and delete them, each in a sheet.
 * Maintainers and above change them; everyone who can open the project sees the names and counts, never a value.
 * A project with none starts from the usual three, ticked and optional.
 */
export function ProjectValues({project, environments, selected, canWrite, onChanged}: {project: string; environments: StoredEnvironment[]; selected: string | null; canWrite: boolean; onChanged: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const base = '/v1/projects/' + encodeURIComponent(project) + '/environments';
  const [sheet, setSheet] = useState<Sheet>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [chosen, setChosen] = useState(usual.map(item => item.value));
  const open = (next: Sheet, text = '') => { setName(text); setSlug(''); setSheet(next); };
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
              <span className="muted">{env.keys} {env.keys === 1 ? 'name' : 'names'} · saved {ago(env.updatedAt)}</span>
              {canWrite ? <span className="rowx">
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
        onClose={close} onDone={() => done('Environment made.')} run={async () => { await call('POST', base, {name, ...(slug.trim() && {slug: slug.trim()})}); }}>
        <Field label="Name" name="name" required autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
        <Field label="Address" name="slug" autoComplete="off" spellCheck={false} value={slug} onChange={event => setSlug(event.target.value)} hint="Lower-case letters, digits and hyphens. Made from the name when empty; it cannot change later." />
      </SheetForm>
      <SheetForm open={sheet?.kind === 'usual'} title="Set up environments" purpose="Untick any you do not need. You can make more later." submit="Make environments" busy="Making…"
        onClose={close} onDone={() => done('Environments made.')} run={async () => { for (const item of usual) if (chosen.includes(item.value)) await call('POST', base, {name: item.label}); }}>
        <Choices legend="Environments" options={usual} chosen={chosen} onChange={setChosen} />
      </SheetForm>
      <SheetForm open={sheet?.kind === 'rename'} title={'Rename ' + (sheet?.kind === 'rename' ? sheet.env.name : '')} purpose="The address and the values stay as they are." submit="Rename" busy="Renaming…"
        onClose={close} onDone={() => done('Environment renamed.')} run={async () => { if (sheet?.kind === 'rename') await call('PATCH', base + '/' + sheet.env.slug, {name}); }}>
        <Field label="Name" name="name" required autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
      </SheetForm>
      <ConfirmSheet open={sheet?.kind === 'delete'} name={sheet?.kind === 'delete' ? sheet.env.name : ''}
        consequence="Its names and values are deleted for good, and so is every pending edit to it. Restore from a backup is the only way back."
        run={async () => { if (sheet?.kind === 'delete') await call('DELETE', base + '/' + sheet.env.slug); }} onClose={close} onDone={() => done('Environment deleted.')} />
      {chosenEnv ? <StoredValues key={chosenEnv.slug} project={project} env={chosenEnv} canWrite={canWrite} onSaved={onChanged} /> : null}
    </section>
  );
}
