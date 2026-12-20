import type {ReactNode} from 'react';
import {Avatar} from './Avatar';

/** One person: avatar, name and address, and their role and actions on the right. A person with no name shows the address. */
export function PersonRow({name, email, children}: {name: string | null; email: string | null; children?: ReactNode}) {
  const shown = name || email || 'Unnamed person';
  return (
    <li className="person">
      <Avatar name={shown} />
      <span className="who2"><b>{shown}</b>{name && email ? <small>{email}</small> : null}</span>
      {children}
    </li>
  );
}
