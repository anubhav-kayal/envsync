import type {StateKind} from './components/states';
import type {CellTarget, VariableCell, VariableRow} from './types';

/** Why a cell is unknown, in the words the screen puts after "Unknown". */
const reasons: Record<string, string> = {
  'older-cli': 'published by an older EnvSync CLI',
  'no-inventory-for-scope': 'no inventory has been published for this scope',
  'stale-inventory': 'the evidence is more than 24 hours old',
  'stale-evidence': 'the evidence is more than 24 hours old',
  'inventory-dated-in-future': 'the inventory is dated in the future',
  'partial-inventory': 'the inventory is partial, so a missing name proves nothing',
  'key-not-covered': 'the inventory does not cover this name',
  'binding-not-checkable': 'the name is set in a way that cannot be checked',
};
export const reasonText = (reason: string | undefined): string => (reason && reasons[reason]) || 'the evidence does not say';

const kinds = {present: 'ok', missing: 'miss', unknown: 'unk'} as const;
/** The shape for a cell: nothing tracking the name is drawn as unknown, with its own word. */
export const kindOfCell = (cell: VariableCell | null | undefined): StateKind => cell ? kinds[cell.status] : 'unk';
export const kindOfTarget = (target: Pick<CellTarget, 'status'>): StateKind => kinds[target.status];

/** The sentence in a cell: the words of the state, then the reason a cell is unknown. */
export function cellWords(cell: VariableCell | null | undefined): string {
  if (!cell) return 'Not tracked';
  if (cell.status === 'unknown') return 'Unknown';
  return cell.status === 'missing' ? 'Missing' : 'Present';
}

/** The sentence at the top of the rail: what is true of the variable, and where. */
export function verdictOf(row: VariableRow, environments: readonly string[]): {kind: StateKind; text: string} {
  const inState = (status: string) => environments.filter(name => row.cells[name]?.status === status);
  const missing = inState('missing');
  const unknown = inState('unknown');
  const untracked = environments.filter(name => !row.cells[name]);
  if (row.state === 'untracked') return {kind: 'unk', text: 'No check covers this name. It appears only in a finding or in the code.'};
  if (missing.length) {
    const needing = missing.flatMap(name => (row.cells[name]?.targets ?? []).filter(target => target.status === 'missing').map(target => target.target));
    return {kind: 'miss', text: 'Missing in ' + missing.join(' and ') + '. Required by ' + needing.join(', ') + '.'};
  }
  if (unknown.length) {
    const first = row.cells[unknown[0] ?? '']?.targets.find(target => target.status === 'unknown');
    return {kind: 'unk', text: 'Unknown in ' + unknown.join(' and ') + ': ' + reasonText(first?.reason) + '.'};
  }
  if (untracked.length) return {kind: 'diff', text: 'Present where it is checked. Nothing checks it in ' + untracked.join(' or ') + '.'};
  return {kind: 'ok', text: 'Present in every environment that checks it.'};
}

const common = ['development', 'staging', 'production'];
/** Development, staging and production first, in that order, as everywhere else; the server lists environments by name. */
export const inOrder = (names: readonly string[]): string[] =>
  [...names].sort((a, b) => (common.includes(a) ? common.indexOf(a) : common.length) - (common.includes(b) ? common.indexOf(b) : common.length) || (a < b ? -1 : 1));

/** A name Find can search for: the server accepts only letters, digits and underscores. */
export const searchable = (text: string): boolean => /^[A-Za-z0-9_]{1,100}$/.test(text);
