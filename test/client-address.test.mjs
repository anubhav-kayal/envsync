import assert from 'node:assert/strict';
import test from 'node:test';
import {clientAddress, normalizeAddress, parseTrustedProxies} from '../src/server/client-address.mjs';

const call = (peer, forwarded, proxies) => clientAddress({
  socket: {remoteAddress: peer}, headers: forwarded === undefined ? {} : {'x-forwarded-for': forwarded},
}, proxies);

test('without trusted proxies the socket address is used and the header is ignored', () => {
  assert.equal(call('203.0.113.9', '198.51.100.1'), '203.0.113.9');
  assert.equal(call('203.0.113.9', '198.51.100.1', parseTrustedProxies('none')), '203.0.113.9');
});

test('a forged forwarded address is ignored', () => {
  const proxies = parseTrustedProxies('10.0.0.0/8');
  // The client prepends a lie; the proxy appends the real peer it saw.
  assert.equal(call('10.0.0.5', '1.2.3.4, 198.51.100.7', proxies), '198.51.100.7');
  // An untrusted peer cannot use the header at all.
  assert.equal(call('198.51.100.7', '1.2.3.4', proxies), '198.51.100.7');
});

test('trusted hops are skipped from the right', () => {
  const proxies = parseTrustedProxies('10.0.0.0/8, 192.168.1.1');
  assert.equal(call('10.0.0.5', '198.51.100.7, 10.1.1.1, 192.168.1.1', proxies), '198.51.100.7');
  assert.equal(call('10.0.0.5', ['9.9.9.9', '198.51.100.7, 10.1.1.1'], proxies), '198.51.100.7');
  assert.equal(call('10.0.0.5', '10.1.1.1, 10.2.2.2', proxies), '10.1.1.1');
  assert.equal(call('10.0.0.5', undefined, proxies), '10.0.0.5');
});

test('an entry that is not an address falls back to the nearest trusted hop', () => {
  const proxies = parseTrustedProxies('10.0.0.0/8');
  assert.equal(call('10.0.0.5', '198.51.100.7, nonsense', proxies), '10.0.0.5');
  assert.equal(call('10.0.0.5', '198.51.100.7, nonsense, 10.9.9.9', proxies), '10.9.9.9');
});

test('IPv6 and IPv4-mapped peers match their ranges', () => {
  const proxies = parseTrustedProxies('10.0.0.0/8, fd00::/8');
  assert.equal(call('::ffff:10.0.0.5', '198.51.100.7', proxies), '198.51.100.7');
  assert.equal(call('fd00::1', '2001:db8::1', proxies), '2001:db8::1');
  assert.equal(normalizeAddress('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeAddress('[2001:DB8::1]'), '2001:db8::1');
  assert.equal(normalizeAddress('example.com'), null);
});

test('proxy settings are parsed strictly', () => {
  assert.equal(parseTrustedProxies(undefined), undefined);
  assert.equal(parseTrustedProxies(' '), undefined);
  for (const bad of ['10.0.0.0/33', '10.0.0.0/8/1', 'proxy.example', '10.0.0.0/x', '10.0.0.0/8,,']) {
    assert.throws(() => parseTrustedProxies(bad), /ENVSYNC_TRUSTED_PROXIES/, bad);
  }
  assert.equal(parseTrustedProxies('10.0.0.1').trusts('10.0.0.1'), true);
  assert.equal(parseTrustedProxies('10.0.0.1').trusts('10.0.0.2'), false);
  assert.equal(parseTrustedProxies('NONE').trusts('10.0.0.1'), false);
});

test('ports and hexadecimal mapped forms are removed from forwarded addresses', () => {
  const proxies = parseTrustedProxies('10.0.0.0/8');
  assert.equal(call('10.0.0.5', '198.51.100.7:51234', proxies), '198.51.100.7');
  assert.equal(call('10.0.0.5', '[2001:db8::1]:443', proxies), '2001:db8::1');
  assert.equal(call('10.0.0.5', '::ffff:c633:6407', proxies), '198.51.100.7');
  assert.equal(normalizeAddress('[::ffff:198.51.100.7]:80'), '198.51.100.7');
  assert.equal(normalizeAddress('1.2.3.4:99999x'), null);
});
