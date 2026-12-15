import {start} from './shell.js';

/** The browser's saved choices. Storage can be blocked, and then nothing is remembered. */
const storage = {
  read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Not remembered; the choice still applies to this page.
    }
  },
};

start({
  document,
  storage,
  fetch: (...request) => fetch(...request),
  location,
  history,
  onHashChange: listener => addEventListener('hashchange', listener),
});
