import {Button} from '../components/Button';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {ProjectRecord} from '../types';
import {useAct} from './useAct';
import {useState} from 'react';

/**
 * The credentials of the projects file, for one project. They keep working until an administrator turns them off here, which
 * is meant to follow moving the project's pipelines to access keys. The steps are listed so the order is never a guess.
 */
export function FileCredentials({project, base, onChanged}: {project: ProjectRecord; base: string; onChanged: () => void}) {
  const {call} = useServices();
  const toast = useToast();
  const act = useAct();
  const [open, setOpen] = useState(false);
  const accepted = project.fileCredentials !== false;
  const set = (accept: boolean) => act(async () => {
    await call('PUT', base + '/file-credentials', {accept});
    onChanged();
    toast({message: accept ? 'The projects file\'s credentials are accepted again for ' + project.name + '.' : 'The projects file\'s credentials no longer open ' + project.name + '.'});
  });
  return (
    <section className="card" aria-label="Credentials from the projects file">
      <h2>Credentials from the projects file</h2>
      <div className="body">
        <p className="plain">
          {accepted ? <State kind="ok">Accepted</State> : <State kind="miss">Refused</State>}{' '}
          {accepted
            ? 'The reader, writer and maintainer tokens in the projects file still open this project. Move to service keys, then turn them off here.'
            : 'The tokens in the projects file are refused for this project, as if they were wrong. Service keys and people are not affected.'}
        </p>
        {accepted ? (
          <>
            <ol className="plain steps">
              <li>Make a service key above, with the permissions the pipeline needs: publish reports for a writer, read for a reader, edit policy for a maintainer.</li>
              <li>Put the key where the token was: <span className="mono">ENVSYNC_PUBLISH_TOKEN</span> or <span className="mono">ENVSYNC_PROJECT_TOKEN</span>. Check that a run passes.</li>
              <li>Remove this project&apos;s tokens from the projects file, then turn them off below. Only this project changes.</li>
            </ol>
            <p className="hint">An older EnvSync image ignores this setting, so remove the tokens from the file as well before relying on it.</p>
          </>
        ) : null}
        <div><Button variant={accepted ? 'danger' : 'secondary'} onClick={() => accepted ? setOpen(true) : void set(true)}>{accepted ? 'Stop accepting file credentials' : 'Accept file credentials again'}</Button></div>
      </div>
      <SheetForm open={open} danger title={'Stop accepting file credentials for ' + project.name} purpose="Pipelines still using the tokens from the projects file fail at once. You can turn them back on."
        submit="Stop accepting them" busy="Saving…" onClose={() => setOpen(false)} onDone={() => setOpen(false)} run={() => set(false)}>
        <p className="plain">Have your pipelines moved to service keys? This changes {project.name} only.</p>
      </SheetForm>
    </section>
  );
}
