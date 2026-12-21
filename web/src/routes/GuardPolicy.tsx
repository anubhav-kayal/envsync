import {useCallback, useEffect, useState} from 'react';
import {ApiError, explain} from '../api';
import {Button} from '../components/Button';
import {Choices, Select} from '../components/Field';
import {Notice} from '../components/Form';
import {SheetForm} from '../components/SheetForm';
import {State} from '../components/State';
import {useToast} from '../components/Toast';
import {useServices} from '../services';

export interface PolicyRecord {
  version: number;
  policy: {mode?: 'advisory' | 'blocking'; blockingRules?: string[]; requireFreshInventory?: boolean};
}

/** The rules a policy can block on, with the plain sentence for each; the first six are blocking until a policy says otherwise. */
export const rules: readonly {value: string; label: string}[] = [
  {value: 'missing-required', label: 'A required variable is missing'},
  {value: 'protected-mapping-change', label: 'A protected mapping changed'},
  {value: 'required-key-removed', label: 'A required variable was removed'},
  {value: 'protected-binding-changed', label: 'A protected binding changed'},
  {value: 'contract-tightened', label: 'A contract became stricter'},
  {value: 'referenced-key-removed', label: 'A variable still read by code was removed'},
  {value: 'undeclared-reference', label: 'Code reads a variable no contract declares'},
  {value: 'potential-public-sensitive-key', label: 'A sensitive name may be exposed publicly'},
  {value: 'possible-secret-exposure', label: 'A possible secret is exposed'},
];
const defaults = rules.slice(0, 6).map(rule => rule.value);

/** The policy as it applies, with the defaults the server uses for what was never set. */
export const effective = ({policy}: PolicyRecord) => ({mode: policy.mode ?? 'advisory', blockingRules: policy.blockingRules ?? defaults, fresh: policy.requireFreshInventory ?? false});

/**
 * The guard policy of a project: advisory or blocking, which findings block, and whether stale inventory blocks.
 * Anyone who can open the project reads it; maintainers and above edit it in a sheet. The version is sent back, so an
 * edit made on top of someone else's is refused rather than lost.
 */
export function GuardPolicy({project, canEdit}: {project: string; canEdit: boolean}) {
  const {call} = useServices();
  const toast = useToast();
  const base = '/v1/projects/' + encodeURIComponent(project) + '/policy';
  const [record, setRecord] = useState<PolicyRecord | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('advisory');
  const [chosen, setChosen] = useState<string[]>(defaults);
  const [fresh, setFresh] = useState(false);
  const load = useCallback(() => call<PolicyRecord>('GET', base).then(setRecord, error => setProblem(explain(error))), [call, base]);
  useEffect(() => { void load(); }, [load]);

  if (problem) return <Notice kind="error">{problem}</Notice>;
  if (!record) return null;
  const now = effective(record);
  const edit = () => {
    setMode(now.mode);
    setChosen(now.blockingRules);
    setFresh(now.fresh);
    setOpen(true);
  };
  const save = async () => {
    try {
      await call('PATCH', base, {mode, blockingRules: rules.map(rule => rule.value).filter(value => chosen.includes(value)), requireFreshInventory: fresh},
        {'content-type': 'application/merge-patch+json', 'if-match': '"' + record.version + '"'});
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) throw new ApiError(412, error.code, 'Someone changed this policy while you were editing. Close this and open it again to see their change.');
      throw error;
    }
    await load();
    toast({message: 'The guard policy is saved.'});
  };
  return (
    <section className="report-section card" aria-labelledby="policy-title">
      <div className="card-head"><h3 id="policy-title">Guard policy</h3>{canEdit ? <Button small onClick={edit}>Edit policy</Button> : null}</div>
      <div className="body">
        <p className="plain">
          {now.mode === 'blocking' ? <State kind="miss">Blocking</State> : <State kind="unk">Advisory</State>}{' '}
          {now.mode === 'blocking' ? 'A change that triggers one of these rules fails the guard.' : 'Findings are reported, and none stops a change.'}
        </p>
        <ul className="findings">
          {rules.filter(rule => now.blockingRules.includes(rule.value)).map(rule => <li key={rule.value}>{rule.label}</li>)}
          {now.fresh ? <li>An inventory that is too old or incomplete</li> : null}
        </ul>
        {!canEdit ? <p className="muted">Maintainers and above change the policy.</p> : null}
      </div>
      <SheetForm open={open} title="Edit the guard policy" purpose="Which findings stop a change when the guard runs."
        submit="Save policy" busy="Saving…" onClose={() => setOpen(false)} onDone={() => setOpen(false)} run={save}>
        <Select label="Mode" hint="Advisory reports findings; blocking fails the guard on the rules ticked below." value={mode} onChange={event => setMode(event.target.value)}
          options={[{value: 'advisory', label: 'Advisory'}, {value: 'blocking', label: 'Blocking'}]} />
        <Choices legend="Rules that block" options={rules} chosen={chosen} onChange={setChosen} />
        <Choices legend="Inventory" options={[{value: 'fresh', label: 'Block when an inventory is too old or incomplete'}]} chosen={fresh ? ['fresh'] : []} onChange={next => setFresh(next.includes('fresh'))} />
      </SheetForm>
    </section>
  );
}
