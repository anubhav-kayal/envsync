import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {application} from './server.mjs';
import {readProjects} from './report.mjs';
import {postgresStore, schema} from './store.mjs';

async function start() {
  const {DATABASE_URL, ENVSYNC_PROJECTS_FILE, HOST = '127.0.0.1', PORT = '8080'} = process.env;
  if (!DATABASE_URL || !ENVSYNC_PROJECTS_FILE) throw new Error();
  const port = Number(PORT);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error();
  const projects = readProjects(await readFile(ENVSYNC_PROJECTS_FILE, 'utf8'));
  const pool = new pg.Pool({connectionString: DATABASE_URL, max: 10, statement_timeout: 5000});
  if (process.argv[2] === 'migrate') {
    try {
      await pool.query(schema);
    } finally {
      await pool.end();
    }
    return;
  }

  pool.on('error', () => console.error('EnvSync database connection failed.'));
  await pool.query('SELECT 1 FROM envsync_scans LIMIT 1');
  const store = postgresStore(pool);
  const retention = setInterval(() => {
    store.prune().catch(() => console.error('EnvSync retention job failed.'));
  }, 3600000);
  retention.unref();
  const server = application({store, projects});
  server.on('error', () => {
    console.error('EnvSync could not start listening.');
    process.exit(1);
  });
  server.listen(port, HOST, () => console.log('EnvSync metadata API listening.'));
  function shutDown() {
    clearInterval(retention);
    server.close(() => {
      pool.end().catch(() => { process.exitCode = 1; });
    });
  }
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
}

start().catch(() => {
  console.error('EnvSync could not start. Check database access, migrations, and project credentials.');
  process.exit(1);
});
