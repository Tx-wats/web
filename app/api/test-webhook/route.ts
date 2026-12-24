import { NextRequest, NextResponse } from 'next/server'
import {
  DEFAULT_SIGNATURE_TOLERANCE_SECONDS,
  SIGNATURE_HEADER,
  parseSignatureHeader,
  parseSignatureTimestamp,
} from '@/lib/webhookSignature'
import { TEST_PAYLOAD_MAX_SKEW_MS, parseCanonicalTestPayload } from '@/lib/api'
import type { LookupAddress } from 'node:dns'
import { isWebhookFormat, type WebhookFormat } from '@/types'
import { selectTestDeliveryHeaders } from '@/lib/webhookHeaders'
import { createRateLimiter } from '@/lib/rateLimit'
import { getClientIp, trustedProxyHops } from '@/lib/clientIp'
import {
  BlockedAddressError,
  deliverWebhook,
  describeDeliveryError,
  redirectTarget,
  resolvePublicAddresses,
} from '@/lib/webhookProxy'
import { WEBHOOK_URL_MESSAGES, validateWebhookUrl } from '@/lib/stellar'

/**
 * Request bodies are small ({ url, body, signature, format, payload, headers }).
 * Headers and the alert payload together can exceed 4 KB.
 */
const MAX_BODY_BYTES = 8192
/**
 * Signature computed in the browser over `body` (lib/webhookSignature):
 * `t=<unix seconds>,v1=<hex HMAC-SHA256>`.
 */
const SIGNATURE_FORMAT = /^t=\d+,v1=[0-9a-f]{64}$/
const RATE_LIMIT = 10
const RATE_WINDOW_MS = 60_000
/**
 * Absolute deadline for the whole delivery: DNS pre-check, connect, TLS,
 * response headers and body. Not an idle timeout (#398).
 */
const TIMEOUT_MS = 10000

// Per process unless a shared store is passed; see docs/rate-limiting.md.
const rateLimit = createRateLimiter(RATE_LIMIT, RATE_WINDOW_MS)

const STALE_MESSAGE = `Test payload is more than ${
  TEST_PAYLOAD_MAX_SKEW_MS / 60_000
} minutes from server time; check your device clock and retry`

const fail = (status: number, error: string, headers?: HeadersInit) =>
  NextResponse.json({ ok: false, error }, { status, headers })

const timedOut = (durationMs: number) =>
  NextResponse.json(
    { status: 504, ok: false, durationMs, error: 'Webhook request timed out' },
    { status: 504 }
  )

/** Only the dashboard itself may use the proxy (#261). */
function isSameOrigin(req: NextRequest): boolean {
  const site = req.headers.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  const origin = req.headers.get('origin')
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export async function POST(req: NextRequest) {
  const startTime = Date.now()
  const now = startTime

  if (!isSameOrigin(req))
    return fail(403, 'Cross-origin requests are not allowed')

  const clientIp = getClientIp(req.headers, req.ip, trustedProxyHops())
  const limit = await rateLimit(clientIp)
  if (!limit.allowed) {
    return fail(429, 'Too many test webhook requests', {
      'Retry-After': String(Math.ceil(limit.retryAfterMs / 1000)),
    })
  }

  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return fail(413, 'Request body too large')
  }
  let data: Record<string, unknown>
  try {
    const text = await req.text()
    if (Buffer.byteLength(text) > MAX_BODY_BYTES)
      return fail(413, 'Request body too large')
    data = JSON.parse(text)
    if (typeof data !== 'object' || data === null)
      throw new Error('not an object')
  } catch {
    return fail(400, 'Malformed request body')
  }

  // NOTE: never log the request body or headers here; the body carries a
  // webhook payload and, from older clients, possibly a signing secret.
  const { url, body, signature } = data
  // The signing secret must stay in the browser; sign there and send only
  // the signature. Reject rather than silently accept a leaked secret.
  if ('secret' in data)
    return fail(400, 'Do not send the signing secret; send a signature')
  if (!url || typeof url !== 'string')
    return fail(400, 'A valid url is required')
  // Replays (#616) send a real alert through the same path as test
  // deliveries: same signing, formats, headers, timeout and rate limit.
  const replay = data.replay === true
  if (data.replay !== undefined && typeof data.replay !== 'boolean')
    return fail(400, 'replay must be a boolean')
  if (replay && (typeof data.alertId !== 'string' || !data.alertId))
    return fail(400, 'A valid alertId is required for replays')
  // Default to the raw JSON payload; Slack and Discord bodies are checked
  // against the alert they summarise (#409).
  const format = data.format ?? 'json'
  if (!isWebhookFormat(format)) return fail(400, 'Unsupported webhook format')

  if (
    typeof body !== 'string' ||
    !parseCanonicalTestPayload(body, format as WebhookFormat, data.payload)
  ) {
    // Distinguish a stale/future payload so the user can check their clock.
    const stale =
      typeof body === 'string' &&
      parseCanonicalTestPayload(body, format as WebhookFormat, data.payload, {
        now,
        maxSkewMs: Infinity,
      })
    if (stale) return fail(400, STALE_MESSAGE)
    return fail(400, 'body must be a test payload built by the dashboard')
  }
  // Signature computed in the browser over `body` (lib/webhookSignature).
  // The proxy cannot verify it (it has no secret), so it checks the shape
  // and freshness of the timestamp.
  let signedAt: number | null = null
  if (signature !== undefined) {
    if (typeof signature !== 'string') return fail(400, 'Invalid signature')
    if (!SIGNATURE_FORMAT.test(signature) || !parseSignatureHeader(signature))
      return fail(400, 'Invalid signature')
    signedAt = parseSignatureTimestamp(signature)
    if (signedAt === null) return fail(400, 'Invalid signature')
  }

  if (
    typeof body !== 'string' ||
    !parseCanonicalTestPayload(body, format as WebhookFormat, data.payload)
  const parsedPayload =
    typeof body === 'string'
      ? parseCanonicalTestPayload(body, format as WebhookFormat, data.payload, {
          now,
        })
      : null
  if (!parsedPayload) {
  if (
    typeof body !== 'string' ||
    !parseCanonicalTestPayload(body, format as WebhookFormat, data.payload, {
      now,
    })
  ) {
    // Distinguish a stale/future payload so the user can check their clock.
    const stale =
      typeof body === 'string' &&
      parseCanonicalTestPayload(body, format as WebhookFormat, data.payload, {
        now,
        maxSkewMs: Infinity,
      })
    if (stale) return fail(400, STALE_MESSAGE)
    return fail(400, 'body must be a test payload built by the dashboard')
  }
  // The browser signs `body` as `t=<unix>,v1=<hex>` (lib/webhookSignature),
  // with a second `v1=` entry while a previous secret is still in rotation.
  // The proxy cannot verify it (it has no secret), so it only checks the shape.
  let signatureCount = 0
  if (signature !== undefined) {
    if (typeof signature !== 'string') return fail(400, 'Invalid signature')
    const parsed = parseSignatureHeader(signature)
    if (!parsed) return fail(400, 'Invalid signature')
    signatureCount = parsed.signatures.length
    // Replay protection (#401): the signature's t= must be fresh as well.
    const signedAt = parseSignatureTimestamp(signature)
    if (
      signedAt === null ||
      Math.abs(now / 1000 - signedAt) > DEFAULT_SIGNATURE_TOLERANCE_SECONDS
    ) {
      return fail(400, STALE_MESSAGE)
    }
      parseCanonicalTestPayload(
        body,
        format as WebhookFormat,
        data.payload,
        { now, maxSkewMs: Infinity }
      )
    if (stale) return fail(400, STALE_MESSAGE)
    return fail(400, 'body must be a test payload built by the dashboard')
  }

  // Replay protection (#401): the signature's t= must be fresh as well.
  if (
    signedAt !== null &&
    Math.abs(now / 1000 - signedAt) > DEFAULT_SIGNATURE_TOLERANCE_SECONDS
  ) {
    return fail(400, STALE_MESSAGE)
  }
  // The browser signs `body` as `t=<unix>,v1=<hex>` (lib/webhookSignature).
  // The proxy cannot verify it (it has no secret), so it only checks the shape.
  if (
    signature !== undefined &&
    (typeof signature !== 'string' || !parseSignatureHeader(signature))
  ) {
    return fail(400, 'Invalid signature')
  }
  if (
    typeof body !== 'string' ||
    !parseCanonicalTestPayload(body, format as WebhookFormat, data.payload)
  ) {
    // Distinguish a stale/future payload so the user can check their clock.
    const stale =
      typeof body === 'string' &&
      parseCanonicalTestPayload(body, { now, maxSkewMs: Infinity })
    if (stale) return fail(400, STALE_MESSAGE)
    return fail(
      400,
      replay
        ? 'body must be a canonical alert payload built by the dashboard'
        : 'body must be a test payload built by the dashboard'
    )

  // Enforce the same URL policy as the form (#620): no credentials in the
  // URL (Node would turn them into an Authorization header) and no plain
  // http on mainnet. The network comes from the payload, then the request.
  const network =
    (parsedPayload as { network?: unknown }).network ?? data.network
  const urlCheck = validateWebhookUrl(
    url,
    typeof network === 'string' ? network : undefined
  )
  if (!urlCheck.valid) {
    return fail(400, WEBHOOK_URL_MESSAGES[urlCheck.reason])
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return fail(400, WEBHOOK_URL_MESSAGES.invalid_url)
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    return fail(400, 'Only http and https protocols are supported')
  }

  // SSRF prevention (#259, #260): reject non-public IP literals and names that
  // resolve to any non-public address. The vetted addresses are then pinned
  // for the connection, so the name is resolved once and cannot rebind.
  if (classifyHost(parsedUrl.hostname) !== 'public') {
    return fail(403, 'Private and loopback target URLs are blocked')
  }
  // One deadline covers the lookup and the delivery together (#398).
  const deadline = AbortSignal.timeout(TIMEOUT_MS)
  let addresses: LookupAddress[] | undefined
  if (!isIpLiteral(parsedUrl.hostname)) {
    try {
      addresses = await resolvePublicAddresses(parsedUrl.hostname, deadline)
    } catch (err) {
      if (err instanceof BlockedAddressError) {
        return fail(403, 'Private and loopback target URLs are blocked')
      }
      if ((err as { name?: string })?.name === 'TimeoutError') {
        return timedOut(Date.now() - startTime)
      }
      return fail(400, 'Could not resolve the webhook host')
    }
  }

  // Only dashboard-built payloads (test deliveries and replays) are forwarded
  // (#261), byte for byte, with the browser's signature header passed through
  // unchanged.
  const bodyString = body
  // Only allow-listed custom headers are forwarded (#408); the rest are dropped.
  const headers: Record<string, string> = {
    ...selectTestDeliveryHeaders(data.headers),
    'Content-Type': 'application/json',
  }
  if (typeof signature === 'string') headers[SIGNATURE_HEADER] = signature
  if (replay) headers['X-Alert-Replay'] = 'true'

  try {
    const remainingMs = Math.max(1, TIMEOUT_MS - (Date.now() - startTime))
    const res = await deliverWebhook(
      parsedUrl,
      bodyString,
      headers,
      remainingMs,
      { addresses, signal: deadline }
    )
    const durationMs = Date.now() - startTime
    // Redirects are never followed; report where the receiver points so the
    // user can update the URL (#399). Origin and path only.
    const isRedirect = res.status >= 300 && res.status < 400
    const location = isRedirect ? redirectTarget(res.location, parsedUrl) : null
    return NextResponse.json({
      ok: res.ok,
      status: res.status,
      durationMs,
      ...(location ? { redirect: location } : {}),
      ...(res.ok ? {} : { error: describeDeliveryError(res.status) }),
      ...(location ? { redirectTo: location } : {}),
      bodySnippet: res.bodySnippet,
      ...(signatureCount > 0 ? { signatureCount } : {}),
      ...(replay ? { replay: true } : {}),
      ...(location ? { location } : {}),
    })
  } catch (err) {
    const durationMs = Date.now() - startTime
    if ((err as { name?: string })?.name === 'TimeoutError') {
      return timedOut(durationMs)
    }
    return NextResponse.json(
      {
        ok: false,
        status: 502,
        durationMs,
        error: describeDeliveryError(undefined, err),
        error: describeDeliveryError(err),
        status: 502,
        ok: false,
        durationMs,
        error: message,
        ...(replay ? { replay: true } : {}),
      },
      { status: 502 }
    )
  }
}
