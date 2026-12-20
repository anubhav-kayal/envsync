import {ApiError} from './api';

/** A passkey request or answer in the JSON form the server and the browser both speak. */
export type Json = Record<string, any>;

/** The browser's passkey support, passed in as a service so a test can give it a fake. */
export interface Passkeys {
  /** Whether this browser can make and use passkeys at all. */
  supported: boolean;
  /** Makes a passkey for the options the server sent; the answer is sent back as it is. */
  create(options: Json): Promise<Json>;
  /** Uses one of the person's passkeys for the options the server sent. */
  get(options: Json): Promise<Json>;
}

const fromBase64Url = (text: string): ArrayBuffer => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, letter => letter.charCodeAt(0)).buffer;
};
const toBase64Url = (buffer: ArrayBuffer | null): string | undefined => {
  if (!buffer) return undefined;
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Options as the browser wants them, when it has no JSON helper of its own: the binary fields come from text. */
function withBuffers(options: Json): Json {
  const list = (items: Json[] | undefined) => items?.map(item => ({...item, id: fromBase64Url(item.id)}));
  return {
    ...options,
    challenge: fromBase64Url(options.challenge),
    ...(options.user ? {user: {...options.user, id: fromBase64Url(options.user.id)}} : {}),
    ...(options.excludeCredentials ? {excludeCredentials: list(options.excludeCredentials)} : {}),
    ...(options.allowCredentials ? {allowCredentials: list(options.allowCredentials)} : {}),
  };
}

/** What the browser answered, as text the server reads, when it has no `toJSON` of its own. */
function asJson(credential: PublicKeyCredential): Json {
  const response = credential.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  return {
    id: credential.id, rawId: toBase64Url(credential.rawId), type: credential.type, clientExtensionResults: credential.getClientExtensionResults(),
    ...(credential.authenticatorAttachment ? {authenticatorAttachment: credential.authenticatorAttachment} : {}),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      ...(response.attestationObject ? {attestationObject: toBase64Url(response.attestationObject), transports: response.getTransports?.() ?? []} : {}),
      ...(response.authenticatorData ? {authenticatorData: toBase64Url(response.authenticatorData), signature: toBase64Url(response.signature), userHandle: toBase64Url(response.userHandle)} : {}),
    },
  };
}

/** The sentence for a ceremony the person did not finish or the browser refused. */
function refused(failure: unknown): ApiError {
  const name = failure instanceof DOMException || failure instanceof Error ? failure.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return new ApiError(400, 'passkey_cancelled', 'The passkey was not used. It may have been cancelled or taken too long. Try again.');
  if (name === 'InvalidStateError') return new ApiError(400, 'passkey_exists', 'This device already has a passkey for your account.');
  return new ApiError(400, 'passkey', 'This browser could not use a passkey.');
}

async function ceremony(kind: 'create' | 'get', options: Json): Promise<Json> {
  const native = PublicKeyCredential as unknown as {parseCreationOptionsFromJSON?: (json: Json) => Json; parseRequestOptionsFromJSON?: (json: Json) => Json};
  const parse = kind === 'create' ? native.parseCreationOptionsFromJSON : native.parseRequestOptionsFromJSON;
  try {
    const publicKey = parse ? parse.call(PublicKeyCredential, options) : withBuffers(options);
    const found = await navigator.credentials[kind]({publicKey} as CredentialCreationOptions & CredentialRequestOptions) as PublicKeyCredential | null;
    if (!found) throw new DOMException('No passkey', 'NotAllowedError');
    return typeof (found as {toJSON?: unknown}).toJSON === 'function' ? (found as unknown as {toJSON(): Json}).toJSON() : asJson(found);
  } catch (failure) {
    throw refused(failure);
  }
}

export const browserPasskeys: Passkeys = {
  get supported() {
    return typeof PublicKeyCredential !== 'undefined' && typeof navigator !== 'undefined' && Boolean(navigator.credentials);
  },
  create: options => ceremony('create', options),
  get: options => ceremony('get', options),
};
