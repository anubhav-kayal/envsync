import {createReport} from './app.js';

/**
 * Starts the dashboard. `context` carries everything that is not a module: the document and fetch.
 * Handlers are in place before the first await, so the page works while the server is still answering.
 */
export async function start(context) {
  const {document, fetch} = context;
  const report = createReport({document, fetch});
  const methods = await fetch('/v1/auth/methods').then(response => response.ok ? response.json() : {}, () => ({}));
  await report.sessionProjects(methods).catch(() => {});
}
