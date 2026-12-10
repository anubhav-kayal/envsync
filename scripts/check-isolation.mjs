import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {verifyRestrictedRole} from '../src/server/store.mjs';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 1});
const first = 'isolation-' + randomUUID();
const second = 'isolation-' + randomUUID();
const scan = randomUUID();
try {
  await verifyRestrictedRole(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('envsync.project', $1, true)", [first]);
    await client.query('INSERT INTO envsync_scans(project, id, payload) VALUES ($1, $2, $3)',
      [first, scan, {revision: 'a'.repeat(40)}]);
    assert.equal((await client.query('SELECT id FROM envsync_scans WHERE id = $1', [scan])).rowCount, 1);

    await client.query("SELECT set_config('envsync.project', $1, true)", [second]);
    assert.equal((await client.query('SELECT id FROM envsync_scans WHERE id = $1', [scan])).rowCount, 0);
    await assert.rejects(client.query('INSERT INTO envsync_scans(project, id, payload) VALUES ($1, $2, $3)',
      [first, randomUUID(), {}]), {code: '42501'});
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
  const result = await pool.query('SELECT id FROM envsync_scans');
  assert.equal(result.rowCount, 0);
  console.log('Restricted PostgreSQL role denies cross-project access, cross-project writes, and unscoped reads.');
} finally {
  await pool.end();
}
