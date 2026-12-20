import {useEffect, useState} from 'react';
import {explain} from '../api';
import {Notice} from '../components/Form';
import {hrefFor} from '../router';
import {useServices} from '../services';
import type {Organization} from '../types';
import {Activity} from './Activity';

/** Everything recorded in the organization with this address: its people, invitations, workspaces and projects. Administrators only. */
export function OrgActivity({address}: {address: string}) {
  const {call} = useServices();
  const [state, setState] = useState<{org?: Organization; error?: string} | null>(null);
  useEffect(() => {
    let current = true;
    call<{items: Organization[]}>('GET', '/v1/organizations').then(
      ({items}) => { if (current) setState({org: items.find(item => item.address === address)}); },
      error => { if (current) setState({error: explain(error)}); });
    return () => { current = false; };
  }, [call, address]);
  const back = <a className="btn ghost" href={hrefFor('org', address)}>Back to the directory</a>;
  const head = (text: string, sub?: string) => <div className="head"><div><h1>{text}</h1>{sub ? <p>{sub}</p> : null}</div><div className="meta">{back}</div></div>;
  if (!state) return head('Activity', 'Loading…');
  if (state.error) return <>{head('Activity')}<Notice kind="error">{state.error}</Notice></>;
  const {org} = state;
  if (!org) return <>{head('Activity')}<Notice kind="error">That organization does not exist, or you are not in it.</Notice></>;
  if (!['owner', 'administrator'].includes(org.role)) return <>{head('Activity')}<Notice kind="info">Only administrators see the record of an organization.</Notice></>;
  return (
    <>
      {head('Activity · ' + org.name, 'Everything recorded in ' + org.name + ', newest first.')}
      <Activity base={'/v1/organizations/' + encodeURIComponent(org.id) + '/activity'} file={'activity-' + org.address + '.csv'} label={'Everything recorded in ' + org.name} />
    </>
  );
}
