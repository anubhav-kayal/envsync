/** Up to two initials from a name or an address. */
export function initials(name: string): string {
  const words = name.trim().split(/[\s@._-]+/).filter(Boolean);
  const letters = words.length > 1 ? (words[0]?.[0] ?? '') + (words[1]?.[0] ?? '') : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

/** The same name always gets the same one of five colours. */
function tone(name: string): number {
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.charCodeAt(0)) % 997;
  return (sum % 5) + 1;
}

export function Avatar({name, decorative = false}: {name: string; decorative?: boolean}) {
  // Beside the name written out, the avatar adds nothing for a screen reader, so it is hidden from one.
  if (decorative) return <span className={'avatar av' + tone(name)} aria-hidden="true">{initials(name)}</span>;
  return <span className={'avatar av' + tone(name)} role="img" aria-label={name}>{initials(name)}</span>;
}

/** Overlapping avatars; past the limit the rest become "+3". The wrapper names everyone so nobody is lost. */
export function AvatarStack({people, max = 3, total = people.length}: {people: readonly string[]; max?: number; total?: number}) {
  const shown = people.slice(0, max);
  const more = Math.max(total, people.length) - shown.length;
  const unnamed = Math.max(total, people.length) - people.length;
  return (
    <span className="stack" role="group" aria-label={people.length ? people.join(', ') + (unnamed ? ' and ' + unnamed + ' more' : '') : 'Nobody yet'}>
      {shown.map(name => <Avatar key={name} name={name} />)}
      {more > 0 ? <span className="avatar av5" aria-hidden="true">+{more}</span> : null}
    </span>
  );
}
