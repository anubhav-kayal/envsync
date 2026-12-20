import {BlockList, isIP} from 'node:net';

/** Lists the proxies whose X-Forwarded-For header may be believed. An operator mistake is safe to print. */
export class ProxyConfigError extends Error {}

/** Unwraps an IPv4-mapped IPv6 address and drops a zone or brackets. Returns null when it is no address. */
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  // Some load balancers send address:port or [address]:port.
  const bracketed = /^\[(.+)\](?::\d{1,5})?$/.exec(text);
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(text);
  if (bracketed) text = bracketed[1];
  else if (withPort) text = withPort[1];
  text = text.replace(/%.*$/, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(text);
  if (mapped) text = mapped[1];
  else if (hex) {
    const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    text = [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return isIP(text) ? text.toLowerCase() : null;
}

/**
 * Parses ENVSYNC_TRUSTED_PROXIES: "none" (proxies are not used), or a comma-separated
 * list of addresses and CIDR ranges. Unset or blank returns undefined, meaning not configured.
 * @param {string | undefined} text
 * @returns {{trusts(address: string): boolean} | undefined}
 */
export function parseTrustedProxies(text) {
  if (text === undefined || text.trim() === '') return undefined;
  const list = new BlockList();
  if (text.trim().toLowerCase() === 'none') return {trusts: () => false};
  for (const part of text.split(',').map(entry => entry.trim())) {
    const [base, bits, extra] = part.split('/');
    const address = normalizeAddress(base);
    const family = address && isIP(address) === 6 ? 'ipv6' : 'ipv4';
    const size = family === 'ipv6' ? 128 : 32;
    const prefix = bits === undefined ? size : /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
    if (!address || extra !== undefined || prefix < 0 || prefix > size) {
      throw new ProxyConfigError('ENVSYNC_TRUSTED_PROXIES must be "none" or a comma-separated list of addresses and CIDR ranges.');
    }
    if (prefix === size) list.addAddress(address, family);
    else list.addSubnet(address, prefix, family);
  }
  return {
    trusts(address) {
      const normal = normalizeAddress(address);
      return Boolean(normal) && list.check(normal, isIP(normal) === 6 ? 'ipv6' : 'ipv4');
    },
  };
}

/**
 * The address of the caller. It is the socket address unless that peer is a trusted
 * proxy; then X-Forwarded-For is read from the right, skipping trusted hops, so a
 * value the client forged on the left is never reached. An entry that is not an
 * address stops the walk and the nearest trusted hop is used instead.
 * @param {{socket?: {remoteAddress?: string}, headers: Record<string, string | string[] | undefined>}} request
 * @param {{trusts(address: string): boolean} | undefined} proxies
 * @returns {string}
 */
export function clientAddress(request, proxies) {
  const peer = normalizeAddress(request.socket?.remoteAddress) ?? 'unknown';
  if (!proxies || peer === 'unknown' || !proxies.trusts(peer)) return peer;
  const header = request.headers['x-forwarded-for'];
  const hops = (Array.isArray(header) ? header.join(',') : header ?? '').split(',');
  let nearest = peer;
  for (let index = hops.length - 1; index >= 0; index--) {
    const hop = normalizeAddress(hops[index]);
    if (!hop) return nearest;
    if (!proxies.trusts(hop)) return hop;
    nearest = hop;
  }
  return nearest;
}

/** One client normally controls a whole IPv6 /64, so that prefix is the bucket; IPv4 and others are whole. */
export function addressBucket(address) {
  if (!address.includes(':') || address.includes('.')) return address;
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
