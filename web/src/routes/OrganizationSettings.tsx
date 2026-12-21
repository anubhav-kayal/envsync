import {useState} from 'react';
import {ApiError} from '../api';
import {Button} from '../components/Button';
import {ConfirmSheet} from '../components/ConfirmSheet';
import {Choices, Field} from '../components/Field';
import {SheetForm} from '../components/SheetForm';
import {useServices} from '../services';
import type {Organization} from '../types';
import {useAct} from './useAct';

const addressPattern = /^[a-z0-9][a-z0-9._-]{0,99}$/;

/**
 * The organization's name and address in a sheet. Administrators rename; only the owner changes the address, because
 * links and the sign-in of invited people use it. The owner can also start deleting the organization from here.
 */
export function OrganizationSettings({open, organization, onClose, onSaved, onDelete}: {
  open: boolean;
  organization: Organization;
  onClose: () => void;
  onSaved: (organization: Organization, addressChanged: boolean) => void;
  onDelete: () => void;
}) {
  const {call} = useServices();
  const owner = organization.role === 'owner';
  const [name, setName] = useState(organization.name);
  const [address, setAddress] = useState(organization.address);
  const [rule, setRule] = useState(organization.requireSecondFactor === true);
  return (
    <SheetForm open={open} title="Organization settings" purpose={(owner ? 'Name, address and second factor of ' : 'Name and address of ') + organization.name + '.'} submit="Save changes" busy="Saving…" onClose={onClose}
      run={async () => {
        const changes: {name?: string; address?: string; requireSecondFactor?: boolean} = {};
        if (name.trim() !== organization.name) changes.name = name.trim();
        if (address.trim() !== organization.address) {
          if (!addressPattern.test(address.trim())) throw new ApiError(400, 'address', 'Use lower-case letters, digits, dots, hyphens and underscores, starting with a letter or digit. Nothing was changed.');
          changes.address = address.trim();
        }
        if (owner && rule !== (organization.requireSecondFactor === true)) changes.requireSecondFactor = rule;
        if (!Object.keys(changes).length) throw new ApiError(400, 'unchanged', 'Change the name or the address first. Nothing was changed.');
        const saved = await call<Organization>('PATCH', '/v1/organizations/' + encodeURIComponent(organization.id), changes);
        onSaved(saved, changes.address !== undefined);
      }}>
      <Field label="Name" name="organization-name" required maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
      <Field label="Address" name="organization-address" maxLength={100} autoComplete="off" spellCheck={false} disabled={!owner} value={address} onChange={event => setAddress(event.target.value)}
        hint={owner ? 'It appears in links, such as #/org/' + organization.address + '. Old links stop working when it changes.' : 'Only the owner changes the address.'} />
      {owner ? (
        <Choices legend="Second factor" chosen={rule ? ['require'] : []} onChange={next => setRule(next.includes('require'))}
          options={[{value: 'require', label: 'Require a second factor of everyone', note: 'People without one are listed on the People page, and their personal access keys stop working here until they set one up. Anyone may still leave.'}]}
          hint="You need a second factor on your own account first." />
      ) : null}
      {owner ? (
        <div className="danger-zone">
          <p className="plain">Deleting an organization removes its people, workspaces, projects and their data.</p>
          <Button variant="danger" onClick={onDelete}>Delete {organization.name}…</Button>
        </div>
      ) : null}
    </SheetForm>
  );
}

/** Deleting an organization by typing its name. The server wants a sign-in within the last 10 minutes and asks again if it does not have one. */
export function DeleteOrganization({organization, onClose, onDone}: {organization: Organization; onClose: () => void; onDone: () => void}) {
  const {call} = useServices();
  const act = useAct();
  return (
    <ConfirmSheet open name={organization.name} consequence="Its people, workspaces, projects and everything stored for them are removed. The activity record stays. This cannot be undone."
      run={() => act(async () => { await call('DELETE', '/v1/organizations/' + encodeURIComponent(organization.id)); onDone(); })}
      onClose={onClose} onDone={onClose} />
  );
}
