import {start} from './shell.js';

start({document, fetch: (...request) => fetch(...request)});
