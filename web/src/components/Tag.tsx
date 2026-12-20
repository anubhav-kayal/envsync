import type {ReactNode} from 'react';

/** A small label such as "Restricted". */
export function Tag({restricted, children}: {restricted?: boolean; children: ReactNode}) {
  return <span className={'tag' + (restricted ? ' restricted' : '')}>{children}</span>;
}
