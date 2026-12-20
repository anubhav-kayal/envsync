import {useState} from 'react';
import {ApiError} from '../api';
import {Field} from '../components/Field';
import {Form} from '../components/Form';
import {useToast} from '../components/Toast';
import {navigate} from '../router';
import {useServices} from '../services';

/** The invitation code in whatever was pasted: the code itself, or the link that carries it. */
export const codeIn = (text: string): string => /join-[\w-]+/i.exec(text)?.[0] ?? text.trim();

/** What a person with no organization sees: start one, or join with an invitation code. */
export function Start() {
  const {call} = useServices();
  const toast = useToast();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  return (
    <>
      <div className="head"><div><h1>Start or join</h1><p>You are not in an organization yet.</p></div></div>
      <div className="start-grid">
        <section className="card" aria-labelledby="start-organization">
          <h3 id="start-organization">Start an organization</h3>
          <div className="body">
            <p className="plain">An organization holds your workspaces and projects. You become its owner.</p>
            <Form label="Create organization" busy="Creating…" run={async () => {
              const made = await call<{address: string; name: string}>('POST', '/v1/organizations', {name: name.trim()});
              navigate('#/org/' + made.address);
              toast({message: 'Organization ' + made.name + ' created.'});
            }}>
              <Field label="Organization name" name="name" required maxLength={100} autoComplete="organization" value={name} onChange={event => setName(event.target.value)} />
            </Form>
          </div>
        </section>
        <section className="card" aria-labelledby="join-organization">
          <h3 id="join-organization">Join with an invitation</h3>
          <div className="body">
            <p className="plain">Paste the code or the link someone in the organization gave you.</p>
            <Form label="Join" busy="Joining…" settle={() => setCode('')} run={async () => {
              const joined = await call<{organization: {address: string; name: string}}>('POST', '/v1/invitations/accept', {code: codeIn(code)}).catch(error => {
                throw error?.status === 404 ? new ApiError(404, 'invalid', 'That invitation cannot be used. Check the code, or ask for a new one') : error;
              });
              navigate('#/org/' + joined.organization.address);
              toast({message: 'You joined the organization ' + joined.organization.name + '.'});
            }}>
              <Field label="Invitation code or link" name="code" required autoComplete="off" spellCheck={false} value={code} onChange={event => setCode(event.target.value)} hint="Someone in the organization gives you this." />
            </Form>
          </div>
        </section>
      </div>
    </>
  );
}
