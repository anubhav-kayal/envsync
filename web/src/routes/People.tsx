import {useCallback, useEffect, useRef, useState} from 'react';
import {explain, roleName} from '../api';
import {Button} from '../components/Button';
import {Field, Select} from '../components/Field';
import {Notice} from '../components/Form';
import {PersonRow} from '../components/PersonRow';
import {SheetForm} from '../components/SheetForm';
import {Glyph, State} from '../components/State';
import {useToast} from '../components/Toast';
import {Empty} from '../components/Empty';
import {hrefFor, navigate} from '../router';
import {useServices} from '../services';
import type {Member, Organization} from '../types';
import {Invitations} from './PeopleInvitations';
import {RemoveMember} from './PeopleRemove';
import {WorkspacePeople} from './PeopleWorkspaces';
import {useAct} from './useAct';

/** Whether someone in `mine` may change or remove a member in `theirs`: the owner anyone else, an administrator only ordinary members. */
export function canManage(mine: string, theirs: string): boolean {
  return mine === 'owner' ? theirs !== 'owner' : mine === 'administrator' && theirs === 'member';
}

const name = (member: Member) => member.name || member.email || 'Unnamed person';

type Decision = {kind: 'remove' | 'transfer' | 'reset'; member: Member} | {kind: 'leave'} | null;

type Loaded =
  | {state: 'loading'}
  | {state: 'error'; message: string}
  | {state: 'missing'}
  | {state: 'ready'; org: Organization; members: Member[]; memberError?: string};

/**
 * The people of an organization: who is in it, search, role changes, removal, leaving and handing over ownership, then
 * who is in each workspace and the invitations. Owners and administrators see the lists; an ordinary member sees only how to leave.
 */
export function People({address}: {address: string}) {
  const {call} = useServices();
  const toast = useToast();
  const act = useAct();
  const [loaded, setLoaded] = useState<Loaded>({state: 'loading'});
  const [version, setVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [decision, setDecision] = useState<Decision>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reload = useCallback(() => setVersion(value => value + 1), []);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const {items} = await call<{items: Organization[]}>('GET', '/v1/organizations');
        const org = items.find(item => item.address === address);
        if (!org) return void (current && setLoaded({state: 'missing'}));
        if (!['owner', 'administrator'].includes(org.role)) return void (current && setLoaded({state: 'ready', org, members: []}));
        try {
          const {items: members} = await call<{items: Member[]}>('GET', '/v1/organizations/' + encodeURIComponent(org.id) + '/members');
          if (current) setLoaded({state: 'ready', org, members});
        } catch (error) {
          if (current) setLoaded({state: 'ready', org, members: [], memberError: explain(error)});
        }
      } catch (error) {
        if (current) setLoaded({state: 'error', message: explain(error)});
      }
    })();
    return () => { current = false; };
  }, [call, address, version]);

  const ready = loaded.state === 'ready';
  useEffect(() => { if (ready) heading.current?.focus(); }, [ready, address]);

  if (loaded.state === 'loading') return <div className="head"><div><h1>People</h1><p role="status">Loading…</p></div></div>;
  if (loaded.state === 'error') return <><div className="head"><div><h1>People</h1></div></div><Notice kind="error">{loaded.message}</Notice></>;
  if (loaded.state === 'missing') {
    return (
      <><div className="head"><div><h1>People</h1></div></div>
        <Notice kind="error">That organization does not exist, or you are not in it. <a href="#/">Back to the directory</a></Notice></>
    );
  }
  const {org, members, memberError} = loaded;
  const admin = ['owner', 'administrator'].includes(org.role);
  const base = '/v1/organizations/' + encodeURIComponent(org.id);
  const word = search.trim().toLowerCase();
  const lacking = members.filter(member => member.hasFactor === false).length;
  const shown = members.filter(member => (name(member) + ' ' + (member.email ?? '')).toLowerCase().includes(word));
  const change = (path: string, method: string, body: unknown, message: string) => async () => {
    setProblem(null);
    try {
      await act(async () => {
        await call(method, path, body);
        reload();
        toast({message});
      });
    } catch (error) {
      setProblem(explain(error));
    }
  };
  const memberBase = (member: Member) => base + '/members/' + encodeURIComponent(member.userId);

  return (
    <div className="stack-page">
      <div className="head">
        <div>
          <h1 tabIndex={-1} ref={heading}>People</h1>
          <p>{org.name} · {admin ? members.length + (members.length === 1 ? ' person' : ' people') : 'you are ' + roleName(org.role).toLowerCase()}</p>
        </div>
        <div className="meta"><a className="btn ghost" href={hrefFor('org', org.address)}>Back to the directory</a></div>
      </div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <section className="card" aria-labelledby="people-members">
        <h3 id="people-members">Members</h3>
        <div className="body">
          {admin ? (memberError ? <Notice kind="error">{memberError}</Notice> : (
            <>
              <Field label="Search people" name="search" type="search" autoComplete="off" placeholder="Name or email" value={search} onChange={event => setSearch(event.target.value)} />
              {org.requireSecondFactor && lacking ? <Notice kind="info">{lacking === 1 ? '1 person has' : lacking + ' people have'} no second factor yet. Their personal access keys do not work here until they set one up.</Notice> : null}
              <ul className="plist-body">
                {shown.map(member => {
                  const manage = canManage(org.role, member.role);
                  return (
                    <PersonRow key={member.userId} name={member.name} email={member.email}>
                      <span className="role">
                        <span className="tag"><Glyph kind="stored" />{roleName(member.role)}</span>
                        {member.hasFactor === undefined ? null : member.hasFactor ? <State kind="ok">Second factor on</State> : <State kind={org.requireSecondFactor ? 'miss' : 'unk'}>No second factor</State>}
                        {manage ? (
                          <Select label="" aria-label={'Role of ' + name(member)} name="role" value={member.role === 'administrator' ? 'administrator' : 'member'}
                            options={[{value: 'member', label: 'Member'}, {value: 'administrator', label: 'Administrator'}]}
                            onChange={event => void change(memberBase(member), 'PATCH', {role: event.target.value}, name(member) + ' is now ' + (event.target.value === 'member' ? 'an ordinary member' : 'an administrator') + '.')()} />
                        ) : null}
                        {manage ? <Button small variant="danger" aria-label={'Remove ' + name(member)} onClick={() => setDecision({kind: 'remove', member})}>Remove</Button> : null}
                        {org.role === 'owner' && member.role !== 'owner' && member.hasFactor
                          ? <Button small variant="danger" aria-label={'Reset second factors of ' + name(member)} onClick={() => setDecision({kind: 'reset', member})}>Reset second factors</Button> : null}
                        {org.role === 'owner' && member.role !== 'owner'
                          ? <Button small aria-label={'Hand ownership to ' + name(member)} onClick={() => setDecision({kind: 'transfer', member})}>Make owner</Button> : null}
                      </span>
                    </PersonRow>
                  );
                })}
              </ul>
              {word && !shown.length ? <p role="status" className="muted">Nobody matches that search.</p> : null}
            </>
          )) : <p className="plain">Only administrators see who else is in this organization.</p>}
        </div>
      </section>
      {admin && members.length ? <WorkspacePeople organizationId={org.id} people={members} /> : null}
      {admin ? <Invitations org={org} /> : null}
      <section className="card" aria-labelledby="people-you">
        <h3 id="people-you">Your place</h3>
        <div className="body">
          {org.role === 'owner'
            ? <p className="plain">You own this organization. Hand it to someone else before you leave.</p>
            : <div><Button variant="danger" onClick={() => setDecision({kind: 'leave'})}>Leave this organization</Button></div>}
        </div>
      </section>
      {decision?.kind === 'remove' ? (
        <RemoveMember member={decision.member} label={name(decision.member)} base={memberBase(decision.member)} onClose={() => setDecision(null)}
          onRemoved={revoked => { reload(); toast({message: name(decision.member) + ' is removed' + (revoked ? ' and ' + (revoked === 1 ? 'a key is' : revoked + ' keys are') + ' revoked.' : '.')}); }} />
      ) : null}
      {decision?.kind === 'transfer' ? (
        <SheetForm open danger title={'Hand ownership to ' + name(decision.member)} purpose="You become an administrator. Only the owner can hand ownership over again." submit="Hand over ownership" busy="Handing over…"
          onClose={() => setDecision(null)} onDone={() => setDecision(null)}
          run={() => act(async () => { await call('POST', base + '/transfer', {userId: decision.member.userId}); reload(); toast({message: name(decision.member) + ' is now the owner.'}); })}>
          <p className="plain">Hand ownership to {name(decision.member)}?</p>
        </SheetForm>
      ) : null}
      {decision?.kind === 'reset' ? (
        <SheetForm open danger title={'Reset second factors of ' + name(decision.member)} purpose="For someone who has lost their authenticator, passkeys and recovery codes."
          submit="Reset second factors" busy="Resetting…" onClose={() => setDecision(null)} onDone={() => setDecision(null)}
          run={() => act(async () => { await call('POST', memberBase(decision.member) + '/reset-factors'); reload(); toast({message: name(decision.member) + ' can now sign in with their password alone and set up again.'}); })}>
          <p className="plain">{name(decision.member)} loses every second factor and recovery code, and is signed out everywhere. This works only for someone who belongs to no other organization; for anyone else an operator resets them. The reset is recorded in the activity and in their own security record.</p>
        </SheetForm>
      ) : null}
      {decision?.kind === 'leave' ? (
        <SheetForm open danger title={'Leave ' + org.name} purpose="You lose access to everything in it until someone invites you again." submit={'Leave ' + org.name} busy="Leaving…"
          onClose={() => setDecision(null)} onDone={() => setDecision(null)}
          run={() => act(async () => { await call('POST', base + '/leave'); navigate('#/'); })}>
          <p className="plain">Leave {org.name}?</p>
        </SheetForm>
      ) : null}
      {!members.length && admin && !memberError ? <Empty title="Nobody else is here yet">Invite someone with the invitation form below.</Empty> : null}
    </div>
  );
}
