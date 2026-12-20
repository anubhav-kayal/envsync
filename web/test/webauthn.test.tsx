import './support';
import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {ApiError} from '../src/api';
import {browserPasskeys} from '../src/webauthn';

const g = globalThis as Record<string, any>;
const original = {credential: g.PublicKeyCredential, credentials: Object.getOwnPropertyDescriptor(navigator, 'credentials')};
afterEach(() => {
  g.PublicKeyCredential = original.credential;
  if (original.credentials) Object.defineProperty(navigator, 'credentials', original.credentials);
  else delete (navigator as any).credentials;
});
const give = (credentials: unknown) => Object.defineProperty(navigator, 'credentials', {value: credentials, configurable: true});
const bytes = (text: string) => Uint8Array.from(Buffer.from(text)).buffer;

test('passkeys are supported only where the browser has the credential API', () => {
  g.PublicKeyCredential = undefined;
  assert.equal(browserPasskeys.supported, false);
  g.PublicKeyCredential = class {};
  give({create: async () => null, get: async () => null});
  assert.equal(browserPasskeys.supported, true);
});

test('a browser with the JSON helpers is given the options through them and answers in JSON', async () => {
  const seen: unknown[] = [];
  g.PublicKeyCredential = class { static parseCreationOptionsFromJSON(json: unknown) { seen.push(json); return {parsed: true}; } };
  give({create: async (request: unknown) => { seen.push(request); return {toJSON: () => ({id: 'abc', type: 'public-key'})}; }});
  assert.deepEqual(await browserPasskeys.create({challenge: 'Y2g'}), {id: 'abc', type: 'public-key'});
  assert.deepEqual(seen, [{challenge: 'Y2g'}, {publicKey: {parsed: true}}]);
});

test('a browser without the helpers gets bytes from the text fields and its answer is turned into text', async () => {
  g.PublicKeyCredential = class {};
  let asked: any;
  give({get: async (request: any) => {
    asked = request.publicKey;
    return {id: 'cred', rawId: bytes('raw'), type: 'public-key', getClientExtensionResults: () => ({}), response: {clientDataJSON: bytes('data'), authenticatorData: bytes('auth'), signature: bytes('sig'), userHandle: null}};
  }});
  const answer = await browserPasskeys.get({challenge: 'Y2hhbGw', allowCredentials: [{id: 'Y3JlZA', type: 'public-key'}]});
  assert.equal(Buffer.from(asked.challenge).toString(), 'chall');
  assert.equal(Buffer.from(asked.allowCredentials[0].id).toString(), 'cred');
  assert.deepEqual(answer.response, {clientDataJSON: Buffer.from('data').toString('base64url'), authenticatorData: Buffer.from('auth').toString('base64url'), signature: Buffer.from('sig').toString('base64url'), userHandle: undefined});
  assert.equal(answer.rawId, Buffer.from('raw').toString('base64url'));
});

test('a cancelled ceremony is a plain sentence, not a crash', async () => {
  g.PublicKeyCredential = class {};
  give({create: async () => { throw new DOMException('no', 'NotAllowedError'); }});
  await assert.rejects(browserPasskeys.create({challenge: 'Y2g', user: {id: 'dQ'}}), (failure: unknown) => failure instanceof ApiError && failure.code === 'passkey_cancelled' && /cancelled/.test(failure.message));
  give({create: async () => { throw new DOMException('dup', 'InvalidStateError'); }});
  await assert.rejects(browserPasskeys.create({challenge: 'Y2g', user: {id: 'dQ'}}), (failure: unknown) => failure instanceof ApiError && failure.code === 'passkey_exists');
});
