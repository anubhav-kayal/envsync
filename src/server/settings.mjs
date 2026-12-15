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
 * @returns {{accounts: boolean, origin: string | undefined, signup: 'invite' | 'open',
 *   trustedProxies: {trusts(address: string): boolean} | undefined}}
 */
export function readSettings(env) {
  const flag = (env.ENVSYNC_ACCOUNTS ?? '').trim().toLowerCase();
  if (!['', 'true', 'false'].includes(flag)) throw new ConfigError('ENVSYNC_ACCOUNTS must be true or false.');
  let trustedProxies;
  try {
    trustedProxies = parseTrustedProxies(env.ENVSYNC_TRUSTED_PROXIES);
  } catch (error) {
    throw error instanceof ProxyConfigError ? new ConfigError(error.message) : error;
  }
  if (flag !== 'true') return {accounts: false, origin: undefined, signup: 'invite', trustedProxies};
  const origin = parseOrigin(env.ENVSYNC_ORIGIN?.trim());
  if (!trustedProxies) {
    throw new ConfigError('Set ENVSYNC_TRUSTED_PROXIES to your proxies\' addresses or CIDR ranges, or to none, when ENVSYNC_ACCOUNTS=true.');
  }
  const signup = (env.ENVSYNC_SIGNUP ?? '').trim().toLowerCase() || 'invite';
  if (signup !== 'invite' && signup !== 'open') throw new ConfigError('ENVSYNC_SIGNUP must be invite or open.');
  return {accounts: true, origin, signup, trustedProxies};
}
