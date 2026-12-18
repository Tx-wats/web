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
    const validated = validateContractsPage(page.contracts)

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
  const payload: WatchedContract = { ...contract }
  if (payload.webhook_secret === undefined) {
    delete payload.webhook_secret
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

export function createContract(
  contract: WatchedContract
): Promise<WatchedContract> {
  return apiFetch<ContractDto>('/contracts', {
    method: 'POST',
    body: serializeContract(contract),
  }).then(asWatchedContract)
}

export function updateContract(
  contract: WatchedContract
): Promise<WatchedContract> {
  return apiFetch<ContractDto>(
    `/contracts/${encodeURIComponent(contract.id)}`,
    {
      method: 'PUT',
      body: serializeContract(contract),
    }
  ).then(asWatchedContract)
}

export function removeContract(id: string): Promise<void> {
  return apiFetch<void>(`/contracts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}
