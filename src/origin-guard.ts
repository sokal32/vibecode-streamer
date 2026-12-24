import dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import { BlockList, isIP, type LookupFunction } from 'net';

/*
 * Anyone can pass a URL as `stream`, and the server will download it. Without a check, that
 * would open up whatever only the server can reach: its own ports, the local network, or the
 * metadata service of a cloud provider.
 */

/** Everything that is not a public unicast address. */
const privateAddresses = new BlockList();

for (const [address, prefix] of [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv4');
}

for (const [address, prefix] of [
  ['::', 127], // unspecified, loopback
  ['64:ff9b::', 96], // IPv4 behind NAT64
  ['64:ff9b:1::', 48],
  ['2002::', 16], // IPv4 behind 6to4
  ['fc00::', 7], // private
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv6');
}

export class PrivateOriginError extends RangeError {
  constructor(host: string) {
    super(`Streams from private addresses are not allowed: ${host}`);
  }
}

/** Axios options that keep requests, redirects included, away from private addresses. */
export const publicOnly = {
  httpAgent: new http.Agent({ lookup: lookupPublic }),
  httpsAgent: new https.Agent({ lookup: lookupPublic }),
  beforeRedirect: ({ hostname }: { hostname?: string }) => assertPublicHost(hostname ?? ''),
};

/** Rejects private IP addresses. Names are checked by the lookup, when the connection is made. */
export function assertPublicHost(hostname: string): void {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isPrivate(host)) throw new PrivateOriginError(host);
}

/** Checks the very address that will be connected to, so a name can't change in between. */
export function lookupPublic(...[hostname, options, callback]: Parameters<LookupFunction>): void {
  dns.lookup(hostname, options, (error, address, family) => {
    const addresses = Array.isArray(address) ? address.map(entry => entry.address) : [address];

    if (!error && addresses.some(isPrivate)) callback(new PrivateOriginError(hostname), '', 0);
    else callback(error, address, family);
  });
}

function isPrivate(address: string): boolean {
  const version = isIP(address);
  return version !== 0 && privateAddresses.check(address, version === 4 ? 'ipv4' : 'ipv6');
}
