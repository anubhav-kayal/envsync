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

/** Hands a text file to the browser as a download. */
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

start({
  document,
  storage,
  download,
  fetch: (...request) => fetch(...request),
  location,
  history,
  onHashChange: listener => addEventListener('hashchange', listener),
});
