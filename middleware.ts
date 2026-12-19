import { NextRequest, NextResponse } from 'next/server'
import { networkOrigins, apiOrigin } from './lib/networkUrls.mjs'

export function middleware(request: NextRequest) {
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16))
  const nonce = btoa(String.fromCharCode(...nonceBytes))
  // Every network's Horizon and Soroban RPC origin (with overrides), the
  // same allow-list as next.config.mjs, so testnet/futurenet lookups and
  // per-network endpoints are not blocked. These hosts only serve data, so
  // they are restricted to connect-src and never trusted for scripts.
  const connectAllowList = ["'self'", ...apiOrigin(), ...networkOrigins()]
    .filter((source, index, sources) => sources.indexOf(source) === index)
    .join(' ')
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    `style-src 'self' 'unsafe-inline'`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectAllowList}`,
    "frame-src 'self' https://connect.freighter.app",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
}