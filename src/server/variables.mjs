import {buildMatrix} from './matrix.mjs';

const states = new Set(['present', 'missing', 'unknown', 'untracked']);
const flag = value => value === null ? false : value === 'true' ? true : undefined;

/**
 * The filters of the variables view from the query string, or null when one is wrong.
 * `state` is one of present, missing, unknown or untracked; `differs` and `attention` are `true`;
 * `name` is part of a name, matched without regard to case.
 * @param {URLSearchParams} query
 */
export function parseVariableQuery(query) {
  const state = query.get('state');
  const name = query.get('name');
  const differs = flag(query.get('differs'));
  const attention = flag(query.get('attention'));
  if ((state !== null && !states.has(state)) || differs === undefined || attention === undefined
    || (name !== null && !/^[A-Za-z0-9_]{1,100}$/.test(name))) return null;
  return {state, differs, attention, name: name?.toLowerCase() ?? null};
}

/** @param {any[]} rows @param {NonNullable<ReturnType<typeof parseVariableQuery>>} filter */
export function filterRows(rows, {state, differs, attention, name}) {
  return rows.filter(row => (!state || row.state === state) && (!differs || row.differs)
    && (!attention || row.attention) && (!name || row.key.toLowerCase().includes(name)));
}

/**
 * The project's variables view: names against environments from the newest scan and the newest inventory of each scope.
 * `total` counts every name before the filters, so a screen can say how many a filter hides.
 * @param {{scan: {id: string, receivedAt: string, payload: any} | null, inventories: any[], stored?: {slug: string, targets: string[], names: string[]}[], filter: NonNullable<ReturnType<typeof parseVariableQuery>>, now?: number}} input
 */
export function projectVariables({scan, inventories, stored, filter, now}) {
  const matrix = buildMatrix({report: scan?.payload ?? null, inventories, stored, now});
  return {
    scan: scan && {id: scan.id, receivedAt: scan.receivedAt, revision: scan.payload.revision},
    environments: matrix.environments, olderCli: matrix.olderCli,
    total: matrix.rows.length, items: filterRows(matrix.rows, filter),
  };
}
