/** The five states a value can be in. Each is drawn as a shape and written as a word, never colour alone. */
export type StateKind = 'ok' | 'miss' | 'diff' | 'unk' | 'stored';

export const stateWords: Record<StateKind, string> = {
  ok: 'Present',
  miss: 'Missing',
  diff: 'Differs',
  unk: 'Unknown',
  stored: 'Stored',
};

export interface Readiness {
  /** The worst state in the strip, so a gap is never hidden by a good average. */
  kind: StateKind;
  confirmed: number;
  total: number;
  /** The words beside a strip: "2 missing", "1 differs", "3 unknown" or "Ready". */
  summary: string;
}

/** Counts a strip of cells the way the environment card and the fingerprint's text summary do. */
export function readiness(cells: readonly StateKind[]): Readiness {
  const count = (kind: StateKind) => cells.filter(cell => cell === kind).length;
  const missing = count('miss');
  const differs = count('diff');
  const unknown = count('unk');
  const confirmed = count('ok') + count('stored');
  if (missing) return {kind: 'miss', confirmed, total: cells.length, summary: missing + ' missing'};
  if (differs) return {kind: 'diff', confirmed, total: cells.length, summary: differs + ' differ' + (differs === 1 ? 's' : '')};
  if (unknown) return {kind: 'unk', confirmed, total: cells.length, summary: unknown + ' unknown'};
  return {kind: 'ok', confirmed, total: cells.length, summary: cells.length ? 'Ready' : 'Nothing to check'};
}
