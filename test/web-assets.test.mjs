import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {application} from '../src/server/server.mjs';

/** Asks the server for one path and returns the status and headers it wrote. */
function fetchAsset(assets, path) {
  const server = application({projects: new Map(), store: {}, assets});
  return new Promise(resolve => {
    const request = Object.assign(Readable.from([]), {method: 'GET', url: path, headers: {}});
    server.emit('request', request, {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      setHeader() {},
      end(body) { resolve({status: this.status, headers: this.headers, body}); },
    });
  });
}

test('assets are served with a policy that allows only same-origin fonts beyond the existing sources', async () => {
  const assets = new Map([['/app/fonts/x.woff2', {type: 'font/woff2', body: Buffer.from('x')}]]);
  const {status, headers} = await fetchAsset(assets, '/app/fonts/x.woff2');
  assert.equal(status, 200);
  assert.equal(headers['content-security-policy'],
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'");
});

test('assets are revalidated on every load, because the bundle keeps fixed names', async () => {
  const assets = new Map([['/', {type: 'text/html; charset=utf-8', body: Buffer.from('<p>x</p>')}]]);
  const {headers} = await fetchAsset(assets, '/');
  assert.equal(headers['cache-control'], 'no-cache');
});
