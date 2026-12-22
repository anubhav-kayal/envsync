import {useEffect, useState} from 'react';
import {Activity} from './Activity';
import {useServices} from '../services';

/**
 * The person's own security record on the account page: keys made and revoked, and any reset of their second factors.
 * A server that has no such record says nothing here, rather than showing an error.
 */
export function SecurityRecord() {
  const {call} = useServices();
  const [present, setPresent] = useState(false);
  useEffect(() => {
    let current = true;
    call('GET', '/v1/me/security?limit=1').then(() => { if (current) setPresent(true); }, () => {});
    return () => { current = false; };
  }, [call]);
  if (!present) return null;
  return (
    <section className="card" aria-labelledby="account-security">
      <h2 id="account-security">Security record</h2>
      <div className="body">
        <p className="plain">What happened to your account: keys you made or revoked, and any reset of your second factors. Only you see this.</p>
        <Activity base="/v1/me/security" file="security-record.csv" label="Security events" />
      </div>
    </section>
  );
}
