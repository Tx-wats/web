import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

/**
 * Client address for rate limiting (server-only).
 *
 * X-Forwarded-For is set by the client unless a proxy overwrites it, so it is
 * read only when the deployment declares how many proxies sit in front of the
 * app (TRUSTED_PROXY_HOPS). Each trusted proxy appends the address it received
 * the request from, so with N trusted hops the client is the entry N places
 * from the right. Entries further left were supplied by the client and are
 * ignored. With no trusted hops, the header is ignored entirely and the socket
 * address is used.
 */

/**
 * Parses TRUSTED_PROXY_HOPS. Unset, empty or invalid values give 0, which
 * trusts no forwarding headers.
 */
export function trustedProxyHops(
  raw: string | undefined = process.env.TRUSTED_PROXY_HOPS
): number {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') return 0
  const hops = Number(trimmed)
  return Number.isInteger(hops) && hops >= 0 ? hops : 0
}

let warnedMissingAddress = false

/**
 * Emits a single warning per process when no client address can be resolved,
 * so operators know to configure TRUSTED_PROXY_HOPS.
 */
function warnMissingAddressOnce(): void {
  if (warnedMissingAddress) return
  warnedMissingAddress = true
  console.warn(
    '[rate-limit] No client address available (req.ip is undefined and no ' +
      'socket address was found). Falling back to a per-connection bucket. ' +
      'Set TRUSTED_PROXY_HOPS to the number of proxies in front of the app ' +
      'so X-Forwarded-For can be trusted.'
  )
}

/**
 * Returns the client IP for rate limiting. `socketIp` is the connection's
 * address (NextRequest.ip, or the underlying socket's remoteAddress); it is
 * used when the forwarded chain is absent, too short, or does not hold a
 * valid IP at the trusted position.
 *
 * When no address can be determined at all (e.g. `next start` without
 * TRUSTED_PROXY_HOPS), a stable per-connection identifier is returned instead
 * of a single shared bucket, and a warning is logged once per process.
 */
export function getClientIp(
  headers: Pick<Headers, 'get'>,
  socketIp: string | undefined,
  hops: number
): string {
  if (hops > 0) {
    const chain = (headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((entry) => entry.trim())
    const candidate = chain.length >= hops ? chain[chain.length - hops] : ''
    if (candidate && isIP(candidate)) return candidate
  }
  if (socketIp) return socketIp
  warnMissingAddressOnce()
  // Per-connection fallback: unique per request so one visitor cannot exhaust
  // the shared bucket for everyone else.
  return `unknown:${randomUUID()}`
}
