import type {AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode} from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid';

interface Look {
  variant?: ButtonVariant;
  small?: boolean;
  wide?: boolean;
  children?: ReactNode;
}

function classes({variant = 'secondary', small, wide}: Look, extra?: string): string {
  const parts = ['btn'];
  if (variant === 'primary') parts.push('primary');
  else if (variant === 'ghost') parts.push('ghost');
  else if (variant === 'danger') parts.push('danger');
  else if (variant === 'danger-solid') parts.push('danger', 'solid');
  if (small) parts.push('sm');
  if (wide) parts.push('wide');
  if (extra) parts.push(extra);
  return parts.join(' ');
}

/** A button. The type is "button" unless the caller says "submit", so a stray click never submits a form. */
export function Button({variant, small, wide, className, type = 'button', ...rest}: Look & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...rest} type={type} className={classes({variant, small, wide}, className)} />;
}

/** A link that looks like a button, for moving to another address rather than doing something. */
export function ButtonLink({variant, small, wide, className, ...rest}: Look & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...rest} className={classes({variant, small, wide}, className)} />;
}
