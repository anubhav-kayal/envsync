import {createHash, createSign, generateKeyPairSync, randomBytes} from 'node:crypto';

// A passkey made in software for tests: it answers a registration with an attestation of the "none" kind and signs
// assertions with ES256, which is what a real authenticator sends, so the server's checks run on genuine inputs.

const b64 = buffer => Buffer.from(buffer).toString('base64url');
const sha256 = data => createHash('sha256').update(data).digest();

/** CBOR head for a byte string or text string of this length. */
function head(major, length) {
  if (length < 24) return Buffer.from([major << 5 | length]);
  if (length < 256) return Buffer.from([major << 5 | 24, length]);
  return Buffer.from([major << 5 | 25, length >> 8, length & 255]);
}
const bytes = buffer => Buffer.concat([head(2, buffer.length), buffer]);
const text = value => Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);

/**
 * @param {{origin: string, counter?: number}} site `origin` is the page the passkey is used on
 */
export function softPasskey({origin, counter = 0}) {
  const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve: 'P-256'});
  const jwk = publicKey.export({format: 'jwk'});
  const id = randomBytes(32);
  const rpIdHash = sha256(new URL(origin).hostname);
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]), bytes(Buffer.from(jwk.x, 'base64url')), Buffer.from([0x22]), bytes(Buffer.from(jwk.y, 'base64url'))]);
  const clientData = (type, challenge, from) => Buffer.from(JSON.stringify({type, challenge, origin: from ?? origin, crossOrigin: false}));
  const authData = (flags, count, attested) => Buffer.concat([rpIdHash, Buffer.from([flags]), Buffer.from([count >>> 24, count >>> 16 & 255, count >>> 8 & 255, count & 255]), ...(attested ? [Buffer.alloc(16), Buffer.from([0, id.length]), id, cose] : [])]);
  return {
    id: b64(id),
    /** The answer to a registration request. */
    register(options, {from = undefined} = {}) {
      const data = clientData('webauthn.create', options.challenge, from);
      const attestation = Buffer.concat([Buffer.from([0xa3]), text('fmt'), text('none'), text('attStmt'), Buffer.from([0xa0]), text('authData'), bytes(authData(0x41, counter, true))]);
      return {id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {},
        response: {clientDataJSON: b64(data), attestationObject: b64(attestation), transports: ['internal']}};
    },
    /** The answer to an authentication request; the counter goes up by one unless `count` says otherwise. */
    assert(options, {from = undefined, count = undefined} = {}) {
      counter = count ?? counter + 1;
      const data = clientData('webauthn.get', options.challenge, from);
      const auth = authData(0x01, counter, false);
      const signature = createSign('sha256').update(Buffer.concat([auth, sha256(data)])).sign(privateKey);
      return {id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {},
        response: {clientDataJSON: b64(data), authenticatorData: b64(auth), signature: b64(signature)}};
    },
  };
}
