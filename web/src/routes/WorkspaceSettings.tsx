import {useState} from 'react';
import {ApiError} from '../api';
import {Button} from '../components/Button';
import {ConfirmSheet} from '../components/ConfirmSheet';
import {Field} from '../components/Field';
import {SheetForm} from '../components/SheetForm';
import {useServices} from '../services';
import type {Workspace} from '../types';

/** A workspace's name and description in a sheet, with a way into deleting it for those who may. */
export function WorkspaceSettings({workspace, onClose, onSaved, onDelete}: {workspace: Workspace; onClose: () => void; onSaved: (workspace: Workspace) => void; onDelete: () => void}) {
  const {call} = useServices();
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description);
  return (
    <SheetForm open title={'Settings of ' + workspace.name} purpose="The name and description people see in the directory." submit="Save changes" busy="Saving…" onClose={onClose}
      run={async () => {
        const changes: {name?: string; description?: string} = {};
        if (name.trim() !== workspace.name) changes.name = name.trim();
        if (description.trim() !== workspace.description) changes.description = description.trim();
        if (!Object.keys(changes).length) throw new ApiError(400, 'unchanged', 'Change the name or the description first. Nothing was changed.');
        onSaved(await call<Workspace>('PATCH', '/v1/workspaces/' + encodeURIComponent(workspace.id), changes));
      }}>
      <Field label="Workspace name" name="workspace-name" required maxLength={100} autoComplete="off" value={name} onChange={event => setName(event.target.value)} />
      <Field label="Description" name="workspace-description" maxLength={500} autoComplete="off" value={description} onChange={event => setDescription(event.target.value)} hint="Optional." />
      <div className="danger-zone">
        <p className="plain">Deleting a workspace removes every project in it, with their reports and keys.</p>
        <Button variant="danger" onClick={onDelete}>Delete {workspace.name}…</Button>
      </div>
    </SheetForm>
  );
}

/** Deleting a workspace by typing its name. */
export function DeleteWorkspace({workspace, onClose, onDone}: {workspace: Workspace; onClose: () => void; onDone: () => void}) {
  const {call} = useServices();
  return (
    <ConfirmSheet open name={workspace.name} consequence="Every project in it is removed with its reports, keys and activity of its own. The activity record of the organization stays. This cannot be undone."
      run={async () => { await call('DELETE', '/v1/workspaces/' + encodeURIComponent(workspace.id)); }} onClose={onClose} onDone={onDone} />
  );
}
