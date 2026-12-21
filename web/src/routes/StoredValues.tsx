import {useCallback, useEffect, useState} from 'react';
import {explain} from '../api';
import {Button} from '../components/Button';
import {Empty} from '../components/Empty';
import {Notice} from '../components/Form';
import {SecretValue} from '../components/SecretValue';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {StoredEnvironment} from '../types';
import {useAct} from './useAct';

/** How long values stay in the page once read: the same ten minutes the second-factor check lasts. */
export const keepMs = 10 * 60 * 1000;

/**
 * The names an environment holds, each as a hidden value. Showing one reads the environment's values through the
 * server, which asks for the second factor first (the check opens in place and the reveal then goes on). The values
 * live only in this component's memory: Hide drops one from the page, Lock drops them all and ends the check on this
 * session at once, and they are dropped after ten minutes anyway. Nothing is written to browser storage.
 */
export function StoredValues({project, env}: {project: string; env: StoredEnvironment}) {
  const {call} = useServices();
  const act = useAct();
  const toast = useToast();
  const path = '/v1/projects/' + encodeURIComponent(project) + '/environments/' + encodeURIComponent(env.slug) + '/values';
  const [names, setNames] = useState<string[] | null>(null);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    call<{names: string[]}>('GET', path + '?format=names').then(
      data => { if (current) setNames([...data.names].sort()); },
      error => { if (current) setProblem(explain(error)); });
    return () => { current = false; };
  }, [call, path, env.revision]);

  const forget = useCallback(() => { setValues(null); setShown([]); }, []);
  useEffect(() => {
    if (!values) return;
    const timer = setTimeout(forget, keepMs);
    return () => clearTimeout(timer);
  }, [values, forget]);

  function reveal(name: string) {
    setBusy(name);
    setProblem(null);
    act(async () => {
      const read = values ?? (await call<{values: Record<string, string>}>('GET', path + '?format=json')).values;
      setValues(read);
      setShown(list => list.includes(name) ? list : [...list, name]);
    }).catch(error => setProblem(explain(error))).finally(() => setBusy(null));
  }
  async function lock() {
    forget();
    try {
      await call('DELETE', '/v1/me/verify');
      toast({message: 'Locked. Showing a value asks for your second factor again.'});
    } catch (error) {
      setProblem(explain(error));
    }
  }
  const list = values ? Object.keys(values).sort() : names;
  return (
    <section className="values" aria-label={'Values in ' + env.name}>
      <div className="stored-head">
        <h3>{env.name}</h3>
        <span className="rowx">
          {shown.length ? <Button small onClick={() => setShown([])}>Hide all</Button> : null}
          {values ? <Button small onClick={() => void lock()}>Lock values</Button> : null}
        </span>
      </div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {list && !list.length ? <Empty title="No names in this environment yet">Names and values you add here are stored sealed, and shown only after a second-factor check.</Empty> : null}
      {list?.length ? (
        <div className="card vlist">
          {list.map(name => {
            const visible = values !== null && shown.includes(name);
            return <SecretValue key={name} lane={name} mode={visible ? 'revealed' : 'masked'} value={visible ? values[name] : undefined}
              busy={busy === name} onReveal={() => reveal(name)} onHide={() => setShown(items => items.filter(item => item !== name))} />;
          })}
        </div>
      ) : null}
      {!list && !problem ? <p className="muted" role="status">Loading…</p> : null}
    </section>
  );
}
