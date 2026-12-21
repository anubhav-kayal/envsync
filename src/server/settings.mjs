import {isIP} from 'node:net';
import {parseTrustedProxies, ProxyConfigError} from './client-address.mjs';
import {ConfigError} from './migrations.mjs';

/** Hosts a browser treats as secure without https, so development works over plain http. */
function loopback(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.startsWith('127.');
  return isIP(host) === 6 && (host === '::1' || /^(?:0:){6}1$|^0{0,4}(?::0{1,4}){6}:0{0,3}1$/.test(host));
}

/** The canonical origin (scheme, host, port) EnvSync is served from, or a ConfigError the operator can fix. */
export function parseOrigin(text) {
  if (!text) throw new ConfigError('Set ENVSYNC_ORIGIN to the address people use, for example https://envsync.example.org.');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError('ENVSYNC_ORIGIN must be an address such as https://envsync.example.org.');
  }
  const bare = (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash && !url.username && !url.password;
  if (!bare || !/^[a-z]+:\/\/[^/?#@]+\/?$/i.test(text)) {
    throw new ConfigError('ENVSYNC_ORIGIN must be only a scheme, host and optional port, with no path.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname))) {
    throw new ConfigError('ENVSYNC_ORIGIN must use https, or http on localhost for development.');
  }
  return url.origin;
}

/**
 * Reads the switches that choose between today's mode and accounts mode.
 * Accounts mode needs ENVSYNC_ORIGIN and ENVSYNC_TRUSTED_PROXIES; without ENVSYNC_ACCOUNTS=true
 * every account setting is ignored and nothing changes.
 * @param {Record<string, string | undefined>} env
 * @param {(message: string) => void} [warn] told when a setting that today's mode does not use is ignored
 * The vault (stored values) is a third switch on top of accounts mode, and refuses to start without what protects it:
 * a key file, and a database role that cannot bypass row-level security.
 * `ENVSYNC_PUBLIC_HANDOFF=true` also lets a handoff be made without an account; it is off unless set.
 * `ENVSYNC_LANDING=false` sends signed-out visitors straight to the sign-in instead of the product page; it is on unless set.
 * @returns {{accounts: boolean, vault: boolean, publicHandoff: boolean, landing: boolean, origin: string | undefined, signup: 'invite' | 'open',
 *   trustedProxies: {trusts(address: string): boolean} | undefined}}
 */
export function readSettings(env, warn = message => console.warn(message)) {
  const flag = (env.ENVSYNC_ACCOUNTS ?? '').trim().toLowerCase();
  if (!['', 'true', 'false'].includes(flag)) throw new ConfigError('ENVSYNC_ACCOUNTS must be true or false.');
  let trustedProxies;
  try {
    trustedProxies = parseTrustedProxies(env.ENVSYNC_TRUSTED_PROXIES);
  } catch (error) {
    throw error instanceof ProxyConfigError ? new ConfigError(error.message) : error;
  }
  const vaultFlag = (env.ENVSYNC_VAULT ?? '').trim().toLowerCase();
  const vaultValid = ['', 'true', 'false'].includes(vaultFlag);
  // Today's mode has never read this setting, so a stray value there is ignored with a warning rather than stopping startup.
  if (!vaultValid && flag === 'true') throw new ConfigError('ENVSYNC_VAULT must be true or false.');
  const vault = vaultFlag === 'true';
  if (flag !== 'true') {
    if (!vaultValid) warn('ENVSYNC_VAULT is ignored: it must be true or false, and only matters with ENVSYNC_ACCOUNTS=true.');
    if (vault) throw new ConfigError('ENVSYNC_VAULT needs ENVSYNC_ACCOUNTS=true: stored values belong to people and projects in the database.');
    return {accounts: false, vault: false, publicHandoff: false, landing: false, origin: undefined, signup: 'invite', trustedProxies};
  }
  const origin = parseOrigin(env.ENVSYNC_ORIGIN?.trim());
  if (!trustedProxies) {
    throw new ConfigError('Set ENVSYNC_TRUSTED_PROXIES to your proxies\' addresses or CIDR ranges, or to none, when ENVSYNC_ACCOUNTS=true.');
  }
  const signup = (env.ENVSYNC_SIGNUP ?? '').trim().toLowerCase() || 'invite';
  if (signup !== 'invite' && signup !== 'open') throw new ConfigError('ENVSYNC_SIGNUP must be invite or open.');
  if (vault && !env.ENVSYNC_KEYS_FILE?.trim()) throw new ConfigError('Set ENVSYNC_KEYS_FILE: the vault seals every value with it and cannot run without it.');
  if (vault && env.ENVSYNC_REQUIRE_RLS !== 'true') throw new ConfigError('Set ENVSYNC_REQUIRE_RLS=true: the vault runs only as a database role that cannot bypass row-level security.');
  const publicFlag = (env.ENVSYNC_PUBLIC_HANDOFF ?? '').trim().toLowerCase();
  if (!['', 'true', 'false'].includes(publicFlag)) throw new ConfigError('ENVSYNC_PUBLIC_HANDOFF must be true or false.');
  const landingFlag = (env.ENVSYNC_LANDING ?? '').trim().toLowerCase();
  if (!['', 'true', 'false'].includes(landingFlag)) throw new ConfigError('ENVSYNC_LANDING must be true or false.');
  return {accounts: true, vault, publicHandoff: publicFlag === 'true', landing: landingFlag !== 'false', origin, signup, trustedProxies};
}

/**
 * The address in oidc.json is where the provider sends people back, and ENVSYNC_ORIGIN is what every
 * change is checked against. If they differ, sign-in would land on a site whose cookie and checks do not match.
 * @param {{origin?: unknown}} config the parsed oidc.json
 * @param {string} origin the canonical ENVSYNC_ORIGIN
 */
export function checkOidcOrigin(config, origin) {
  let configured;
  try {
    configured = new URL(String(config?.origin)).origin;
  } catch {
    throw new ConfigError('oidc.json needs an origin that matches ENVSYNC_ORIGIN.');
  }
  if (configured !== origin) throw new ConfigError('The origin in oidc.json (' + configured + ') must be the same as ENVSYNC_ORIGIN (' + origin + ').');
}
