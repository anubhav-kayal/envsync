import type {Report} from './types';
import type {StateKind} from './components/states';

export interface Strip {
  /** The environment's name as the report spells it, such as "production". */
  name: string;
  /** The short label beside a mini strip: dev, stg, prod. */
  label: string;
  cells: StateKind[];
}

export interface ProjectReadiness {
  /** The worst first: 0 missing, 1 unknown, 2 ready, 3 no report. */
  rank: number;
  kind: StateKind;
  /** The sentence beside the strips: "2 missing in production", "Ready everywhere", "No report yet". */
  sentence: string;
  missing: number;
  unknown: number;
  strips: Strip[];
}

const shortNames: Record<string, string> = {development: 'dev', staging: 'stg', production: 'prod'};
const order = ['development', 'staging', 'production'];
const cell: Record<string, StateKind> = {present: 'ok', absent: 'miss', unknown: 'unk'};

/** The environment a target belongs to: the part after the last slash of "billing/production". */
export const environmentOf = (target: string): string => target.slice(target.lastIndexOf('/') + 1);

/**
 * Turns a report into one strip per environment, with one bar per variable in the same order in every strip, so a gap
 * lines up. A variable an environment was not checked for is drawn as unknown. Development, staging and production
 * come first, in that order; other environments follow as the report names them.
 */
export function stripsOf(report: Report): Strip[] {
  const keys = [...new Set(report.checks.map(check => check.key))];
  const names = [...new Set(report.checks.map(check => environmentOf(check.target)))]
    .sort((a, b) => (order.includes(a) ? order.indexOf(a) : order.length) - (order.includes(b) ? order.indexOf(b) : order.length));
  return names.map(name => ({
    name,
    label: shortNames[name] ?? name.slice(0, 4),
    cells: keys.map(key => {
      const found = report.checks.filter(check => check.key === key && environmentOf(check.target) === name);
      // A variable checked for several targets of one environment shows its worst state.
      if (found.some(check => check.status === 'absent')) return 'miss';
      if (found.some(check => check.status === 'unknown')) return 'unk';
      return found.length ? (cell[found[0]?.status ?? 'unknown'] ?? 'unk') : 'unk';
    }),
  }));
}

/** Where a project stands, from its newest report, or from none. */
export function readinessOf(report: Report | null): ProjectReadiness {
  if (!report) return {rank: 3, kind: 'unk', sentence: 'No report yet', missing: 0, unknown: 0, strips: []};
  const strips = stripsOf(report);
  const missing = report.checks.filter(check => check.status === 'absent').length;
  const unknown = report.checks.filter(check => check.status === 'unknown').length;
  const base = {missing, unknown, strips};
  if (missing) {
    const where = strips.filter(strip => strip.cells.includes('miss'));
    return {...base, rank: 0, kind: 'miss', sentence: missing + ' missing' + (where.length === 1 ? ' in ' + where[0]?.name : '')};
  }
  if (unknown) return {...base, rank: 1, kind: 'unk', sentence: unknown + ' unknown'};
  return {...base, rank: 2, kind: 'ok', sentence: strips.length > 1 ? 'Ready everywhere' : 'Ready'};
}

/** How long ago, in words a person would say it. */
export function ago(value: string | undefined, now = Date.now()): string {
  const time = value ? new Date(value).getTime() : NaN;
  if (Number.isNaN(time)) return '';
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : days + ' days ago';
}
