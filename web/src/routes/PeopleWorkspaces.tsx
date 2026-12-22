import {useCallback, useEffect, useState} from 'react';
import {explain, roleName} from '../api';
import {Button} from '../components/Button';
import {Select} from '../components/Field';
import {Notice} from '../components/Form';
import {PersonRow} from '../components/PersonRow';
import {SheetForm} from '../components/SheetForm';
import {useToast} from '../components/Toast';
import {useServices} from '../services';
import type {Member, Workspace} from '../types';

/** The roles a person can have in a workspace, most powerful first. */
const spaceRoles = ['maintainer', 'consumer', 'viewer'];
const roleOptions = spaceRoles.map(role => ({value: role, label: roleName(role)}));
const name = (member: Member) => member.name || member.email || 'Unnamed person';

/** One workspace: its people with a role each, and a sheet to add another ordinary member. */
function WorkspaceCard({space, people}: {space: Workspace; people: readonly Member[]}) {
  const {call} = useServices();
  const toast = useToast();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('viewer');
  const base = '/v1/workspaces/' + encodeURIComponent(space.id) + '/members';
  const load = useCallback(async () => {
    try {
      setMembers((await call<{items: Member[]}>('GET', base)).items);
    } catch (failure) {
      setError(explain(failure));
    }
  }, [call, base]);
  useEffect(() => { void load(); }, [load]);

  async function change(method: string, user: string, body: unknown, message: string) {
    setError(null);
    try {
      await call(method, base + '/' + encodeURIComponent(user), body);
      await load();
      toast({message});
    } catch (failure) {
      setError(explain(failure));
    }
  }
  const listed = new Set((members ?? []).map(member => member.userId));
  const free = people.filter(person => person.role === 'member' && !listed.has(person.userId));
  const chosen = free.find(person => person.userId === who)?.userId ?? free[0]?.userId ?? '';
  return (
    <section className="card" aria-labelledby={'ws-' + space.id}>
      <h3 id={'ws-' + space.id}>{space.name}</h3>
      <div className="body">
        {error ? <Notice kind="error">{error}</Notice> : null}
        {members && members.length ? (
          <ul className="plist-body">
            {members.map(member => (
              <PersonRow key={member.userId} name={member.name} email={member.email}>
                <span className="role">
                  <Select label="" name="role" aria-label={'Role of ' + name(member) + ' in ' + space.name} value={member.role} options={roleOptions}
                    onChange={event => void change('PUT', member.userId, {role: event.target.value}, name(member) + ' is now ' + roleName(event.target.value).toLowerCase() + ' in ' + space.name + '.')} />
                  <Button small variant="danger" aria-label={'Remove ' + name(member) + ' from ' + space.name}
                    onClick={() => void change('DELETE', member.userId, undefined, name(member) + ' is out of ' + space.name + '.')}>Remove</Button>
                </span>
              </PersonRow>
            ))}
          </ul>
        ) : members ? <p className="plain">No ordinary member is listed here yet.</p> : <p role="status" className="muted">Loading…</p>}
        {members ? (free.length
          ? <div><Button onClick={() => { setAdding(true); setRole('viewer'); }}>{'Add to ' + space.name}</Button></div>
          : <p className="section-note">Every ordinary member of the organization is listed here.</p>) : null}
      </div>
      <SheetForm open={adding} title={'Add to ' + space.name} purpose="They reach this workspace with the role you choose." submit={'Add to ' + space.name} busy="Adding…"
        onClose={() => setAdding(false)} onDone={() => setAdding(false)}
        run={async () => {
          await call('PUT', base + '/' + encodeURIComponent(chosen), {role});
          await load();
          toast({message: 'Added to ' + space.name + '.'});
        }}>
        <Select label="Person" name="person" value={chosen} onChange={event => setWho(event.target.value)} options={free.map(person => ({value: person.userId, label: name(person)}))} />
        <Select label="Role" name="role" value={role} onChange={event => setRole(event.target.value)} options={roleOptions} />
      </SheetForm>
    </section>
  );
}

/**
 * Who is in each workspace of an organization, for its administrators: add an ordinary member, change their role in the
 * workspace, or take them out. Owners and administrators reach every workspace without being listed.
 */
export function WorkspacePeople({organizationId, people}: {organizationId: string; people: readonly Member[]}) {
  const {call} = useServices();
  const [spaces, setSpaces] = useState<Workspace[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    call<{items: Workspace[]}>('GET', '/v1/organizations/' + encodeURIComponent(organizationId) + '/workspaces').then(
      ({items}) => { if (current) setSpaces(items); }, failure => { if (current) setError(explain(failure)); });
    return () => { current = false; };
  }, [call, organizationId]);
  return (
    <section aria-labelledby="people-workspaces" className="stack-page">
      <div><h2 id="people-workspaces" className="part-title">Workspaces</h2>
        <p className="section-note">Owners and administrators reach every workspace. An ordinary member reaches only the workspaces they are listed in, with the role given here.</p></div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {spaces && !spaces.length ? <p className="plain">This organization has no workspace yet.</p> : null}
      {(spaces ?? []).map(space => <WorkspaceCard key={space.id} space={space} people={people} />)}
    </section>
  );
}
