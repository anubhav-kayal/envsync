import {randomBytes} from 'node:crypto';

/** A synthetic value no real secret looks like. Tests plant it, then search everywhere it must never be. */
export const newCanary = () => 'canary-' + randomBytes(9).toString('hex');

/**
 * Every place in the database a canary appears in plain form, as `table.column` names: each column of each row of each table,
 * as text, so a value hidden in a JSON column or an array is found too. An empty list means it appears nowhere.
 * @param {import('pg').Pool} admin the owner pool, which sees every row
 * @param {string} canary
 */
export async function inDatabase(admin, canary) {
  const {rows: tables} = await admin.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  const found = [];
  for (const {tablename} of tables) {
    const {rows} = await admin.query(`SELECT j.col, j.val FROM ${tablename} t, jsonb_each_text(to_jsonb(t)) AS j(col, val) WHERE j.val LIKE $1 LIMIT 1`, ['%' + canary + '%']);
    for (const row of rows) found.push(tablename + '.' + row.col);
  }
  return found;
}

/** Collects everything written to the console while `work` runs, and says whether the canary is in it. */
export async function inLogs(canary, work) {
  const lines = [];
  const real = {log: console.log, error: console.error, warn: console.warn, info: console.info};
  for (const name of Object.keys(real)) console[name] = (...parts) => lines.push(parts.map(String).join(' '));
  try {
    await work();
  } finally {
    Object.assign(console, real);
  }
  return lines.some(line => line.includes(canary));
}
