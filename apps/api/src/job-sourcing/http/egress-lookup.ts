import dns from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'

/**
 * Outbound egress guard for third-party source fetches (backlog 341 f): a host on the allow-list must
 * never resolve to an address inside our own network. `guardedLookup` is shaped as a socket `lookup`,
 * where it would vet the very addresses the socket connects to (rebinding-proof). Today `bounded-fetch`
 * can only call it BEFORE fetch (`assertEgressAllowed`), so a DNS answer that changes between that
 * check and fetch's own connect is not caught; see the shortcut note there.
 */
const FORBIDDEN = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  FORBIDDEN.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  // Unspecified, loopback and the old IPv4-compatible form.
  ['::', 96],
  ['100::', 64],
  ['100:0:0:1::', 64],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  // Each carries an IPv4 address inside (translated, NAT64, Teredo, 6to4), a private one included.
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2002::', 16],
] as const) {
  FORBIDDEN.addSubnet(network, prefix, 'ipv6')
}

/** True for every range not meant for public hosts (IANA special-purpose registries), and for anything not an IP. */
export function isForbiddenAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 0) return true
  if (family === 4) return FORBIDDEN.check(ip, 'ipv4')
  // BlockList judges an IPv4-mapped IPv6 address (`::ffff:a.b.c.d` / `::ffff:c0a8:101`) by its IPv4 rules.
  return FORBIDDEN.check(ip, 'ipv6')
}

/**
 * `dns.lookup`-compatible resolver for a socket's `lookup` option. Resolves ONCE with `all: true`;
 * if ANY address is forbidden the whole lookup fails with code `EGRESS_FORBIDDEN_ADDRESS` (no partial
 * use), otherwise it answers in the shape the caller asked for from that same resolution.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '')
    const forbidden = addresses.find((entry) => isForbiddenAddress(entry.address))
    if (addresses.length === 0 || forbidden) {
      // The code leads the message: adapters persist `message` when they report a transport throw.
      const refusal: NodeJS.ErrnoException = new Error(
        `EGRESS_FORBIDDEN_ADDRESS: ${hostname} resolves to ${forbidden ? 'a forbidden address' : 'no address'}`,
      )
      refusal.code = 'EGRESS_FORBIDDEN_ADDRESS'
      return callback(refusal, '')
    }
    if (options.all) return callback(null, addresses)
    const [first] = addresses as [dns.LookupAddress]
    callback(null, first.address, first.family)
  })
}

/**
 * Promise form of `guardedLookup` for a pre-connect check: settles once every address of `hostname`
 * is public, rejects with the `EGRESS_FORBIDDEN_ADDRESS` error otherwise. `signal` keeps the caller's
 * timeout binding while the resolver is slow (getaddrinfo itself cannot be cancelled).
 */
export function assertEgressAllowed(hostname: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    // Stryker disable next-line OptionalChaining: onAbort is only ever registered ON `signal`, so it never runs without one.
    const onAbort = (): void => reject(signal?.reason)
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: a signal aborts at most once and the listener is removed on settle, so `once` changes nothing.
    signal?.addEventListener('abort', onAbort, { once: true })
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: guardedLookup always resolves with all: true; only the unread success shape depends on it.
    guardedLookup(hostname, { all: true }, (err) => {
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve()
    })
  })
}
