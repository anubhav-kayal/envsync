import {start} from './shell.js';

start({
  document,
  fetch: (...request) => fetch(...request),
  location,
  history,
  onHashChange: listener => addEventListener('hashchange', listener),
});
