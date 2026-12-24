import { apiFetch, isApiConfigured } from '@/lib/api'
import { getAlerts, saveContracts } from '@/lib/storage'
import { validateContractEntry } from '@/lib/importSchema'
import { isValidFunctionName, sanitizeAdminFunctionNames } from '@/lib/soroban'
import type { WatchedContract } from '@/types'
import type { WatchedContract as ContractDto } from '@/lib/api-types'

/**
 * ASSUMED tx-watch-core REST routes (not verified against the core repo):
 *   GET    /contracts        -> WatchedContract[]
 *   POST   /contracts        -> WatchedContract   (body: WatchedContract)
 *   PUT    /contracts/:id    -> WatchedContract   (body: WatchedContract)
 *   DELETE /contracts/:id    -> 204 / empty body
 * Contract objects use the same shape as the local WatchedContract type.
 */

// Function-name validation lives in lib/soroban.ts; re-exported here so
// existing imports from '@/lib/contractsApi' keep working.
export { isValidFunctionName, sanitizeAdminFunctionNames }

/**
 * Filter params supported by the contracts page. The dashboard stat tiles
 * link to `/contracts?filter=alerts-today` and `/contracts?filter=webhooks`,
 * so the page needs to understand these values.
 */
export type ContractFilter = 'alerts-today' | 'webhooks'

export const CONTRACT_FILTERS: readonly ContractFilter[] = [
  'alerts-today',
  'webhooks',
]

export const CONTRACT_FILTER_LABELS: Record<ContractFilter, string> = {
  'alerts-today': 'Alerts today',
  webhooks: 'Active webhooks',
}

/**
 * Normalize an arbitrary `?filter=` value into a supported ContractFilter.
 * Returns null for missing/unknown values so callers can ignore them.
 */
export function parseContractFilter(
  value: string | null | undefined
): ContractFilter | null {
  if (!value) return null
  return (CONTRACT_FILTERS as readonly string[]).includes(value)
    ? (value as ContractFilter)
    : null
}

/**
 * Whether a contract has had an alert since local midnight.
 * Uses stored alerts for the contract, falling back to lastAlertAt if present.
 */
export function hasAlertSinceLocalMidnight(
  contract: WatchedContract,
  now: Date = new Date()
): boolean {
  const midnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime()

  try {
    const alerts = getAlerts(contract.contract_id)
    if (alerts && alerts.length > 0) {
      return alerts.some((a) => a.timestamp >= midnight)
    }
  } catch {
    // ignore
  }

  const raw = (contract as { lastAlertAt?: string | null }).lastAlertAt
  if (!raw) return false
  const ts = new Date(raw).getTime()
  if (Number.isNaN(ts)) return false
  return ts >= midnight
}

/**
 * Whether a contract has an active webhook configured (enabled and has a webhook URL).
 */
export function hasActiveWebhooks(contract: WatchedContract): boolean {
  const isEnabled =
    contract.enabled !== false && !(contract as { paused?: boolean }).paused
  const hasUrl = Boolean(
    contract.webhook_url && contract.webhook_url.trim().length > 0
  )
  return isEnabled && hasUrl
}

export const isActiveWebhook = hasActiveWebhooks

/**
 * Apply a contracts-page filter to a list of contracts. Unknown filters
 * return the list unchanged.
 */
export function applyContractFilter(
  contracts: WatchedContract[],
  filter: ContractFilter | null,
  now: Date = new Date()
): WatchedContract[] {
  if (!filter) return contracts
  if (filter === 'alerts-today') {
    return contracts.filter((contract) =>
      hasAlertSinceLocalMidnight(contract, now)
    )
  }
  if (filter === 'webhooks') {
    return contracts.filter((contract) => hasActiveWebhooks(contract))
  }
  return contracts
}

export { isApiConfigured }

/** Default page size requested from tx-watch-core. */
export const CONTRACTS_PAGE_LIMIT = 500

export interface ListContractsOptions {
  /** Maximum number of contracts to fetch across all pages. */
  limit?: number
  /** Page size requested per request (defaults to CONTRACTS_PAGE_LIMIT). */
  pageSize?: number
  /** Cursor to resume from (opaque token returned by a previous page). */
  cursor?: string
  /** Called after each page is validated and persisted locally. */
  onPage?: (page: WatchedContract[], cursor: string | null) => void
}

export interface ListContractsResult {
  contracts: WatchedContract[]
  /** Cursor for the next page, or null when the last page was reached. */
  nextCursor: string | null
  /** True when the loop stopped because the local limit was reached. */
  truncated: boolean
}

interface ContractsPageResponse {
  contracts: unknown[]
  nextCursor: string | null
}

function parseContractsPage(body: unknown): ContractsPageResponse {
  // Accept either a bare array (legacy) or a paginated envelope.
  if (Array.isArray(body)) {
    return { contracts: body, nextCursor: null }
  }
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>
    const items = record.contracts ?? record.items ?? record.data
    if (Array.isArray(items)) {
      const rawCursor =
        record.nextCursor ?? record.next_cursor ?? record.cursor ?? null
      const nextCursor =
        typeof rawCursor === 'string' && rawCursor.length > 0
          ? rawCursor
          : null
      return { contracts: items, nextCursor }
    }
  }
  throw new Error('Invalid contracts response: expected an array or page')
}

function validateContractsPage(entries: unknown[]): WatchedContract[] {
  return entries.map((entry, index) => {
    const result = validateContractEntry(entry)
    if (typeof result === 'string') {
      throw new Error(`Invalid contracts response: entry ${index}: ${result}`)
    }
    return result
  })
}

/**
 * Drop rotation fields whose expiry has already passed so a finished rotation
 * does not linger in the local cache or get sent back to the server.
 */
function pruneExpiredRotation(
  contract: WatchedContract,
  now: number = Date.now()
): WatchedContract {
  const expiresAt = contract.webhook_secret_previous_expires_at
  if (!expiresAt) return contract
  const ts = new Date(expiresAt).getTime()
  if (Number.isNaN(ts) || ts > now) return contract
  const next: WatchedContract = { ...contract }
  delete next.webhook_secret_previous
  delete next.webhook_secret_previous_expires_at
  return next
}

/**
 * Fetch contracts page by page, persisting each validated page locally as it
 * arrives so progress survives a failure mid-load. Stops when the local limit
 * is reached or the server reports no further pages.
 */
export async function listContractsPaginated(
  options: ListContractsOptions = {}
): Promise<ListContractsResult> {
  const limit = options.limit ?? Number.POSITIVE_INFINITY
  const pageSize = options.pageSize ?? CONTRACTS_PAGE_LIMIT
  const collected: WatchedContract[] = []
  let cursor: string | null = options.cursor ?? null
  let truncated = false

  for (;;) {
    const params = new URLSearchParams()
    params.set('limit', String(pageSize))
    if (cursor) params.set('cursor', cursor)

    const body = await apiFetch<unknown>(`/contracts?${params.toString()}`)
    const page = parseContractsPage(body)
    const validated = validateContractsPage(page.contracts).map((contract) =>
      pruneExpiredRotation(contract)
    )

    if (validated.length > 0) {
      collected.push(...validated)
      // Persist incrementally so a later failure keeps earlier progress.
      try {
        saveContracts(collected)
      } catch {
        // storage may be unavailable in some environments; keep going
      }
    }

    options.onPage?.(validated, page.nextCursor)

    if (collected.length >= limit) {
      truncated = true
      cursor = page.nextCursor
      break
    }
    if (!page.nextCursor || validated.length === 0) {
      cursor = null
      break
    }
    cursor = page.nextCursor
  }

  return { contracts: collected, nextCursor: cursor, truncated }
}

/**
 * Rejects the whole list if any entry fails validation, so callers keep the
 * local cache instead of replacing it with records that would later be dropped.
 * Pages through results until the local limit or the last contract is reached.
 */
export async function listContracts(
  options: ListContractsOptions = {}
): Promise<WatchedContract[]> {
  const { contracts } = await listContractsPaginated(options)
  return contracts
}

/**
 * Serialize a contract for the API payload. The full WatchedContract is sent,
 * including `webhook_secret` when present, so the secret is persisted.
 */
function serializeContract(contract: WatchedContract): string {
  const payload: WatchedContract = { ...pruneExpiredRotation(contract) }
  if (payload.webhook_secret === undefined) {
    delete payload.webhook_secret
  }
  if (payload.webhook_secret_previous === undefined) {
    delete payload.webhook_secret_previous
  }
  if (payload.webhook_secret_previous_expires_at === undefined) {
    delete payload.webhook_secret_previous_expires_at
  }
  return JSON.stringify(payload)
}

/**
 * Narrow a core response typed by the generated OpenAPI schema to the client's
 * `WatchedContract`. The shapes match by construction (the spec mirrors
 * `types/index.ts`), and `validateContractEntry` already rejects malformed
 * entries before they reach this point for list responses.
 */
function asWatchedContract(dto: ContractDto): WatchedContract {
  return dto as unknown as WatchedContract
}

/**
 * Error thrown for any non-2xx contracts API response. Carries the HTTP status
 * and, when present, the parsed `Retry-After` delay in milliseconds so the sync
 * layer can classify failures (retryable vs. permanent) and honour backoff.
 */
export class ContractsApiError extends Error {
  status: number
  retryAfterMs?: number
  body?: unknown

  constructor(
    message: string,
    status: number,
    options: { retryAfterMs?: number; body?: unknown } = {}
  ) {
    super(message)
    this.name = 'ContractsApiError'
    this.status = status
    this.retryAfterMs = options.retryAfterMs
    this.body = options.body
  }
}

/**
 * Thrown when an update is rejected because the server copy is newer than the
 * version the client based its edit on (409 Conflict or 412 Precondition
 * Failed). `serverContract` holds the server's current copy when the response
 * body includes it, so the UI can offer "keep mine / take theirs / compare".
 */
export class ConflictError extends ContractsApiError {
  serverContract?: WatchedContract

  constructor(
    message: string,
    status: number,
    options: {
      retryAfterMs?: number
      body?: unknown
      serverContract?: WatchedContract
    } = {}
  ) {
    super(message, status, options)
    this.name = 'ConflictError'
    this.serverContract = options.serverContract
  }
}

/** Parse a Retry-After header (seconds or HTTP-date) into milliseconds. */
function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000)
  }
  const date = Date.parse(trimmed)
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now())
  }
  return undefined
}

function readHeader(headers: unknown, name: string): string | null {
  if (!headers) return null
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name)
  }
  const record = headers as Record<string, string | undefined>
  const key = Object.keys(record).find(
    (k) => k.toLowerCase() === name.toLowerCase()
  )
  return key ? (record[key] ?? null) : null
}

function tryParseJson(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function extractServerContract(body: unknown): WatchedContract | undefined {
  if (!body || typeof body !== 'object') return undefined
  const record = body as Record<string, unknown>
  const candidate =
    record.contract ?? record.serverContract ?? record.current ?? record.data
  if (candidate && typeof candidate === 'object') {
    const result = validateContractEntry(candidate)
    if (typeof result !== 'string') return result
  }
  // Some servers return the current copy at the top level.
  const direct = validateContractEntry(record)
  if (typeof direct !== 'string') return direct
  return undefined
}

function isAlreadyExistsBody(body: unknown, message: string): boolean {
  const text = `${message} ${
    body && typeof body === 'object'
      ? JSON.stringify(body)
      : typeof body === 'string'
        ? body
        : ''
  }`.toLowerCase()
  return (
    text.includes('already exists') ||
    text.includes('already_exists') ||
    text.includes('duplicate')
  )
}

/**
 * Perform a contracts request and normalize failures into ContractsApiError /
 * ConflictError. `apiFetch` throws plain Errors without status information, so
 * we call `fetch` directly here to inspect status, headers and body.
 */
async function contractsRequest<T>(
  path: string,
  init: RequestInit
): Promise<T> {
  const baseUrl = (await import('@/lib/api')).getApiBaseUrl?.() ?? ''
  const apiKey = (await import('@/lib/api')).getApiKey?.() ?? ''
  const url = `${baseUrl.replace(/\/$/, '')}${path}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  let response: Response
  try {
    response = await fetch(url, { ...init, headers })
  } catch (err) {
    // Network failure: surface as a retryable error with status 0.
    throw new ContractsApiError(
      err instanceof Error ? err.message : 'Network error',
      0
    )
  }

  const text = await response.text().catch(() => '')
  const body = tryParseJson(text)

  if (response.ok) {
    return (body ?? undefined) as T
  }

  const message =
    (body && typeof body === 'object' && 'message' in body
      ? String((body as { message: unknown }).message)
      : body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : text) || `Request failed with status ${response.status}`

  const retryAfterMs = parseRetryAfter(readHeader(response.headers, 'Retry-After'))

  if (response.status === 409 || response.status === 412) {
    throw new ConflictError(message, response.status, {
      retryAfterMs,
      body,
      serverContract: extractServerContract(body),
    })
  }

  throw new ContractsApiError(message, response.status, {
    retryAfterMs,
    body,
  })
}

/**
 * Stable idempotency key for a create request. Derived from the contract's
 * client-generated id so retries of the same create reuse the same key.
 */
export function idempotencyKeyFor(contract: WatchedContract): string {
  return `create-${contract.id}`
}

export async function createContract(
  contract: WatchedContract
): Promise<WatchedContract> {
  try {
    const dto = await contractsRequest<ContractDto>('/contracts', {
      method: 'POST',
      body: serializeContract(contract),
      headers: { 'Idempotency-Key': idempotencyKeyFor(contract) },
    })
    return asWatchedContract(dto)
  } catch (err) {
    // A strict server answers "already exists" when a retried create actually
    // succeeded the first time. Treat that as success and store the server copy.
    if (
      err instanceof ContractsApiError &&
      (err.status === 409 || err.status === 422) &&
      isAlreadyExistsBody(err.body, err.message)
    ) {
      const serverCopy = extractServerContract(err.body)
      if (serverCopy && serverCopy.id === contract.id) {
        return serverCopy
      }
      // Fall back to fetching the stored copy by id.
      try {
        const dto = await contractsRequest<ContractDto>(
          `/contracts/${encodeURIComponent(contract.id)}`,
          { method: 'GET' }
        )
        return asWatchedContract(dto)
      } catch {
        // fall through and rethrow the original error
      }
    }
    throw err
  }
}

export async function updateContract(
  contract: WatchedContract
): Promise<WatchedContract> {
  const headers: Record<string, string> = {}
  // Send the version precondition so concurrent edits are detected.
  const version = (contract as { updated_at?: string | null }).updated_at
  if (version) {
    headers['If-Match'] = `"${version}"`
  }
  const dto = await contractsRequest<ContractDto>(
    `/contracts/${encodeURIComponent(contract.id)}`,
    {
      method: 'PUT',
      body: serializeContract(contract),
      headers,
    }
  )
  return asWatchedContract(dto)
}

export function removeContract(id: string): Promise<void> {
  return apiFetch<void>(`/contracts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}
