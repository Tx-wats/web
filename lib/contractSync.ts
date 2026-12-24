import type { WatchedContract } from '@/types'
import {
  getContract,
  getContracts,
  saveContract,
  deleteContract,
  replaceContracts,
  onContractsChange,
  onTxWatchReset,
} from '@/lib/storage'
import {
  isApiConfigured,
  listContractsPaginated,
  createContract,
  updateContract,
  removeContract,
  getContract as fetchRemoteContract,
} from '@/lib/contractsApi'
import {
  CONTRACTS_KEY,
  SYNC_QUEUE_KEY,
  SYNC_STATUS_KEY,
  CONTRACT_SYNC_CURSOR_KEY,
  IDEMPOTENCY_KEY,
} from '@/lib/storageKeys'
import {
  parseWebhookSecretPrevious,
  parseWebhookSecretPreviousExpiresAt,
} from '@/types'

export type SyncState = 'synced' | 'error' | 'conflict' | 'paused'
export interface SyncStatus {
  state: SyncState
  error?: string
  at: number
  /** Local version that failed to save because the server had a newer one. */
  local?: WatchedContract
  /** Server version that caused the conflict. */
  server?: WatchedContract
}

/** Storage key used by the local contract cache; storage events on it signal cross-tab changes. */
export const CONTRACTS_STORAGE_KEY = CONTRACTS_KEY

/**
 * Re-exported from the storage layer so callers get a subscription that fires
 * for both same-tab and cross-tab contract cache writes.
 */
export { onContractsChange }

/** Fired on window whenever a contract's sync status changes. */
export const SYNC_STATUS_EVENT = 'txwatch:sync-status'

export function getSyncStatuses(): Record<string, SyncStatus> {
  try {
    return JSON.parse(localStorage.getItem(SYNC_STATUS_KEY) ?? '{}')
  } catch {
    return {}
  }
}

function setStatus(id: string, status: SyncStatus | null) {
  try {
    const all = getSyncStatuses()
    if (status) all[id] = status
    else delete all[id]
    localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(all))
    if (typeof window !== 'undefined')
      window.dispatchEvent(new Event(SYNC_STATUS_EVENT))
  } catch {
    // status is best-effort
  }
}

/** Automatic retries stop after this many failed attempts; a manual retry starts over. */
export const SYNC_MAX_ATTEMPTS = 5
export const SYNC_RETRY_BASE_MS = 5000
export const SYNC_RETRY_MAX_MS = 5 * 60 * 1000

/** A create/update that failed and is waiting to be replayed (#253). */
export interface PendingSync {
  op: 'create' | 'update'
  contract: WatchedContract
  attempts: number
  nextAttemptAt: number
  /** Stable key sent with create retries so the server can dedupe (#654). */
  idempotencyKey?: string
}

function getIdempotencyKeys(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(IDEMPOTENCY_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/** Return the stable idempotency key for a contract, creating one if needed. */
export function getIdempotencyKey(contractId: string): string {
  const keys = getIdempotencyKeys()
  if (keys[contractId]) return keys[contractId]
  const key =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${contractId}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  keys[contractId] = key
  try {
    localStorage.setItem(IDEMPOTENCY_KEY, JSON.stringify(keys))
  } catch {
    // best-effort
  }
  return key
}

function clearIdempotencyKey(contractId: string) {
  try {
    const keys = getIdempotencyKeys()
    if (!(contractId in keys)) return
    delete keys[contractId]
    localStorage.setItem(IDEMPOTENCY_KEY, JSON.stringify(keys))
  } catch {
    // best-effort
  }
}

/** In-flight push promises per contract id, awaited before deletes (#653). */
const inFlight = new Map<string, Promise<SyncResult>>()

/** Set while the queue is paused because the API rejected our key (401). */
let queuePaused = false

// Drop in-flight bookkeeping on a full reset (#368) so a stale entry can't
// block a future delete or make retryPendingSyncs/retryContractSync think a
// push is still running after "Reset app data".
onTxWatchReset(() => {
  inFlight.clear()
  queuePaused = false
})

export function isSyncQueuePaused(): boolean {
  return queuePaused
}

/** Resume a queue paused by a 401 once a valid API key has been saved (#655). */
export function resumeSyncQueue(): void {
  if (!queuePaused) return
  queuePaused = false
  void retryPendingSyncs({ ignoreBackoff: true })
}

/** Status code carried by an API error, when available. */
function errorStatus(e: unknown): number | undefined {
  if (e && typeof e === 'object') {
    const anyErr = e as { status?: unknown; statusCode?: unknown }
    if (typeof anyErr.status === 'number') return anyErr.status
    if (typeof anyErr.statusCode === 'number') return anyErr.statusCode
  }
  return undefined
}

/** Retry-After header (seconds or HTTP date) in milliseconds, if present. */
function retryAfterMs(e: unknown): number | undefined {
  if (!e || typeof e !== 'object') return undefined
  const anyErr = e as { retryAfter?: unknown; headers?: unknown }
  let raw: unknown = anyErr.retryAfter
  if (
    raw === undefined &&
    anyErr.headers &&
    typeof anyErr.headers === 'object'
  ) {
    const headers = anyErr.headers as Record<string, unknown>
    raw = headers['retry-after'] ?? headers['Retry-After']
  }
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw * 1000
  if (typeof raw === 'string') {
    const seconds = Number(raw)
    if (Number.isFinite(seconds)) return seconds * 1000
    const date = Date.parse(raw)
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now())
  }
  return undefined
}

/** Whether a failure is worth retrying: network errors, 408, 429 and 5xx. */
function isRetryable(e: unknown): boolean {
  const status = errorStatus(e)
  if (status === undefined) return true // network / timeout
  return status === 408 || status === 429 || status >= 500
}

/** Whether the server rejected the payload itself (400/422). */
function isValidationError(e: unknown): boolean {
  const status = errorStatus(e)
  return status === 400 || status === 422
}

/** Whether the server reported a version conflict (409/412). */
function isConflictError(e: unknown): boolean {
  const status = errorStatus(e)
  return status === 409 || status === 412
}

/** Whether a create failed because the contract already exists on the server. */
function isAlreadyExists(e: unknown): boolean {
  const status = errorStatus(e)
  if (status === 409) return true
  const message = errMsg(e).toLowerCase()
  return message.includes('already exists') || message.includes('duplicate')
}

/** Extract the server's copy of a contract from an error response, if any. */
function serverCopyFromError(e: unknown): WatchedContract | undefined {
  if (!e || typeof e !== 'object') return undefined
  const anyErr = e as { body?: unknown; serverContract?: unknown }
  const candidate = anyErr.serverContract ?? anyErr.body
  if (candidate && typeof candidate === 'object' && 'id' in candidate) {
    return candidate as WatchedContract
  }
  return undefined
}

/**
 * Push one contract to the API. Failures are classified (#655):
 * - network/408/429/5xx are queued with backoff (honoring Retry-After)
 * - 400/422 fail immediately with the server's message
 * - 401 pauses the queue without consuming attempts
 * - 409/412 record a conflict for the UI to resolve (#652)
 */
async function pushContract(
  op: PendingSync['op'],
  contract: WatchedContract,
  priorAttempts: number
): Promise<SyncResult> {
  // What is queued now is superseded by this push; anything queued while it
  // is in flight is newer and must be kept.
  const queuedBefore = JSON.stringify(getSyncQueue()[contract.id]?.contract)
  const idempotencyKey =
    op === 'create'
      ? (getSyncQueue()[contract.id]?.idempotencyKey ??
        getIdempotencyKey(contract.id))
      : undefined

  const run = async (): Promise<SyncResult> => {
    try {
      await (op === 'create'
        ? createContract(contract, { idempotencyKey })
        : updateContract(contract))
      updateQueue((queue) => {
        if (
          queue[contract.id] &&
          JSON.stringify(queue[contract.id].contract) === queuedBefore
        ) {
          delete queue[contract.id]
        }
      })
      if (op === 'create') clearIdempotencyKey(contract.id)
      setStatus(contract.id, { state: 'synced', at: Date.now() })
      return { ok: true }
    } catch (e) {
      const error = errMsg(e)

      // 401: pause the queue without consuming attempts (#655).
      if (errorStatus(e) === 401) {
        queuePaused = true
        updateQueue((queue) => {
          queue[contract.id] = {
            op,
            contract,
            attempts: priorAttempts,
            nextAttemptAt: Date.now(),
            idempotencyKey,
          }
        })
        setStatus(contract.id, {
          state: 'paused',
          error: error || 'API key rejected',
          at: Date.now(),
        })
        return { ok: false, error }
      }

      // Create retry that hit "already exists": the server has it (#654).
      if (op === 'create' && isAlreadyExists(e)) {
        const serverContract = serverCopyFromError(e)
        if (serverContract) saveContract(serverContract)
        updateQueue((queue) => {
          if (
            queue[contract.id] &&
            JSON.stringify(queue[contract.id].contract) === queuedBefore
          ) {
            delete queue[contract.id]
          }
        })
        clearIdempotencyKey(contract.id)
        setStatus(contract.id, { state: 'synced', at: Date.now() })
        return { ok: true }
      }

      // 409/412: record a conflict for the UI to resolve (#652).
      if (isConflictError(e)) {
        let serverContract = serverCopyFromError(e)
        if (!serverContract) {
          try {
            serverContract = await fetchRemoteContract(contract.id)
          } catch {
            // server copy unavailable; still surface the conflict
          }
        }
        updateQueue((queue) => {
          delete queue[contract.id]
        })
        setStatus(contract.id, {
          state: 'conflict',
          error,
          at: Date.now(),
          local: contract,
          server: serverContract,
        })
        return { ok: false, error }
      }

      // 400/422: validation errors are terminal, show the server message.
      if (isValidationError(e)) {
        updateQueue((queue) => {
          delete queue[contract.id]
        })
        setStatus(contract.id, { state: 'error', error, at: Date.now() })
        return { ok: false, error }
      }

      // Retryable failures: queue with backoff, honoring Retry-After.
      if (isRetryable(e)) {
        const attempts = priorAttempts + 1
        const delay = retryAfterMs(e) ?? syncRetryDelay(attempts)
        updateQueue((queue) => {
          queue[contract.id] = {
            op,
            contract,
            attempts,
            nextAttemptAt: Date.now() + delay,
            idempotencyKey,
          }
        })
        setStatus(contract.id, {
          state: 'error',
          error:
            attempts >= SYNC_MAX_ATTEMPTS
              ? `${error} (gave up after ${attempts} attempts)`
              : error,
          at: Date.now(),
        })
        return { ok: false, error }
      }

      // Anything else is treated as terminal.
      updateQueue((queue) => {
        delete queue[contract.id]
      })
      setStatus(contract.id, { state: 'error', error, at: Date.now() })
      return { ok: false, error }
    }
  }

  const promise = run()
  inFlight.set(contract.id, promise)
  try {
    return await promise
  } finally {
    if (inFlight.get(contract.id) === promise) inFlight.delete(contract.id)
  }
}

export function getSyncQueue(): Record<string, PendingSync> {
  try {
    return JSON.parse(localStorage.getItem(SYNC_QUEUE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

function updateQueue(mutate: (queue: Record<string, PendingSync>) => void) {
  try {
    const queue = getSyncQueue()
    mutate(queue)
    localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue))
  } catch {
    // queue is best-effort
  }
}

/** Exponential backoff: 5s, 10s, 20s, ... capped at 5 minutes. */
export function syncRetryDelay(attempts: number): number {
  return Math.min(
    SYNC_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1),
    SYNC_RETRY_MAX_MS
  )
}

/** Subscribe to both same-tab and cross-tab sync status updates. */
export function onSyncStatusesChange(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {}

  const handleStorage = (e: StorageEvent) => {
    if (e.key === SYNC_STATUS_KEY) callback()
  }
  const handleLocal = () => callback()

  window.addEventListener('storage', handleStorage)
  window.addEventListener(SYNC_STATUS_EVENT, handleLocal)

  return () => {
    window.removeEventListener('storage', handleStorage)
    window.removeEventListener(SYNC_STATUS_EVENT, handleLocal)
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Sync failed')

export interface SyncResult {
  ok: boolean
  /** Whether the local cache write succeeded. */
  localSaved?: boolean
  error?: string
}

/** Guards against requesting persistence more than once per page load. */
let persistenceRequested = false

/**
 * Ask the browser not to evict our storage under disk pressure (#372).
 * Best-effort and fire-and-forget: unsupported browsers (e.g. Safari) and
 * denied requests are not treated as errors.
 */
function requestPersistentStorageOnce(): void {
  if (persistenceRequested) return
  persistenceRequested = true
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return
  void navigator.storage.persist().catch(() => {
    // best-effort; ignore failures
  })
}

/** Save locally (cache) and push to the API when configured. Never throws. */
export async function syncSaveContract(
  contract: WatchedContract,
  isNew: boolean
): Promise<SyncResult> {
  let localSaved: boolean
  try {
    localSaved = saveContract(contract)
  } catch (err) {
    return {
      ok: false,
      localSaved: false,
      error: err instanceof Error ? err.message : 'Could not save contract',
    }
  }
  if (!localSaved) {
    return { ok: false, localSaved: false, error: 'Storage full' }
  }
  requestPersistentStorageOnce()
  if (!isApiConfigured()) return { ok: true, localSaved: true }
  // A create that never reached the API must still be sent as a create.
  const op =
    isNew || getSyncQueue()[contract.id]?.op === 'create' ? 'create' : 'update'
  return { ...(await pushContract(op, contract, 0)), localSaved: true }
}

/**
 * Replay queued operations whose backoff has elapsed. `ignoreBackoff`
 * (used when the browser comes back online) retries them right away; entries
 * that hit SYNC_MAX_ATTEMPTS are left for a manual retry.
 */
export async function retryPendingSyncs({
  ignoreBackoff = false,
} = {}): Promise<void> {
  if (!isApiConfigured() || queuePaused) return
  const now = Date.now()
  for (const [id, entry] of Object.entries(getSyncQueue())) {
    if (queuePaused) return
    if (inFlight.has(id) || entry.attempts >= SYNC_MAX_ATTEMPTS) continue
    if (!ignoreBackoff && entry.nextAttemptAt > now) continue
    if (!getContract(id)) {
      updateQueue((queue) => {
        delete queue[id]
      })
      continue
    }
    await pushContract(entry.op, entry.contract, entry.attempts)
  }
}

/** Manual retry from the card: retries now and restarts the attempt count. */
export async function retryContractSync(id: string): Promise<SyncResult> {
  if (!isApiConfigured()) return { ok: true }
  if (inFlight.has(id)) return { ok: false, error: 'Sync already in progress' }
  const entry = getSyncQueue()[id]
  const contract = getContract(id) ?? entry?.contract
  if (!contract) return { ok: false, error: 'Contract not found' }
  queuePaused = false
  // Only default to 'update' if the server has previously confirmed this
  // contract; otherwise it has never seen it and a PUT would 404 (#373).
  const everSynced = getSyncStatuses()[id]?.state === 'synced'
  const op = entry?.op ?? (everSynced ? 'update' : 'create')
  return pushContract(op, contract, 0)
}

/** Conflict resolution choice for a contract (#652). */
export type ConflictResolution = 'mine' | 'server'

/**
 * Resolve a 409/412 conflict. `'mine'` re-saves the local version (overwriting
 * the server), `'server'` stores the server's copy locally and clears the
 * conflict. Returns the resulting contract, or null if none is available.
 */
export async function resolveConflict(
  id: string,
  choice: ConflictResolution
): Promise<WatchedContract | null> {
  const status = getSyncStatuses()[id]
  const local = status?.local ?? getContract(id)
  const server = status?.server

  if (choice === 'server') {
    if (!server) return null
    saveContract(server)
    setStatus(id, { state: 'synced', at: Date.now() })
    return server
  }

  if (!local) return null
  saveContract(local)
  setStatus(id, { state: 'synced', at: Date.now() })
  const result = await pushContract('update', local, 0)
  return result.ok ? local : null
}

/** Return both versions of a conflicted contract for side-by-side comparison. */
export function getConflictVersions(id: string): {
  local?: WatchedContract
  server?: WatchedContract
} {
  const status = getSyncStatuses()[id]
  if (status?.state !== 'conflict') return {}
  return { local: status.local, server: status.server }
}

/**
 * Replay the queue on load, when the browser comes back online, and
 * periodically while backoff timers elapse. Returns a stop function.
 */
export function startSyncRetries(): () => void {
  const run = (opts?: { ignoreBackoff?: boolean }) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    void retryPendingSyncs(opts)
  }
  const onOnline = () => run({ ignoreBackoff: true })
  run()
  const timer = setInterval(run, SYNC_RETRY_BASE_MS)
  window.addEventListener('online', onOnline)
  return () => {
    clearInterval(timer)
    window.removeEventListener('online', onOnline)
  }
}

export async function syncDeleteContract(id: string): Promise<SyncResult> {
  // Wait for a running create/save to finish so the delete is not processed
  // before the create on the server (#653).
  const pending = inFlight.get(id)
  if (pending) {
    try {
      await pending
    } catch {
      // ignore; we are deleting anyway
    }
  }
  deleteContract(id)
  setStatus(id, null)
  clearIdempotencyKey(id)
  updateQueue((queue) => {
    delete queue[id]
  })
  if (!isApiConfigured()) return { ok: true }
  try {
    await removeContract(id)
    return { ok: true }
  } catch (e) {
    // Local delete already happened; the next refresh restores it if the API still has it.
    return { ok: false, error: errMsg(e) }
  }
}

/** Maximum number of contracts fetched per page from the API. */
export const CONTRACTS_PAGE_LIMIT = 100

/** Maximum number of pages fetched in a single refresh before giving up. */
export const CONTRACTS_MAX_PAGES = 50

interface ContractSyncCursor {
  /** Cursor to resume from; null/undefined means start from the beginning. */
  cursor?: string | null
  /** Ids already fetched in earlier pages of an interrupted refresh. */
  ids: string[]
}

function getContractSyncCursor(): ContractSyncCursor | null {
  try {
    const raw = localStorage.getItem(CONTRACT_SYNC_CURSOR_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      cursor: typeof parsed.cursor === 'string' ? parsed.cursor : null,
      ids: Array.isArray(parsed.ids) ? parsed.ids : [],
    }
  } catch {
    return null
  }
}

function setContractSyncCursor(cursor: ContractSyncCursor | null) {
  try {
    if (cursor) {
      localStorage.setItem(CONTRACT_SYNC_CURSOR_KEY, JSON.stringify(cursor))
    } else {
      localStorage.removeItem(CONTRACT_SYNC_CURSOR_KEY)
    }
  } catch {
    // cursor is best-effort
  }
}

/**
 * Normalize the previous-secret rotation fields on a contract (#613).
 * Both fields are validated with the shared parsers; when the expiry has
 * passed (or is missing while a previous secret is present) both are dropped
 * so an ongoing rotation is not kept alive past its window.
 */
function normalizePreviousSecret(c: WatchedContract): WatchedContract {
  const previous = parseWebhookSecretPrevious(
    (c as { webhook_secret_previous?: unknown }).webhook_secret_previous
  )
  const expiresAt = parseWebhookSecretPreviousExpiresAt(
    (c as { webhook_secret_previous_expires_at?: unknown })
      .webhook_secret_previous_expires_at
  )
  const expired = expiresAt === undefined || expiresAt <= Date.now()
  if (!previous || expired) {
    const {
      webhook_secret_previous: _p,
      webhook_secret_previous_expires_at: _e,
      ...rest
    } = c as WatchedContract & {
      webhook_secret_previous?: unknown
      webhook_secret_previous_expires_at?: unknown
    }
    return rest as WatchedContract
  }
  return {
    ...c,
    webhook_secret_previous: previous,
    webhook_secret_previous_expires_at: expiresAt,
  }
}

/**
 * With an API configured, the API is the source of truth: replace the local
 * cache with its list, preserving server timestamps.
 *
 * Local-only contracts (not present in the server's list) are handled
 * depending on whether the server has ever confirmed them (#373, #374):
 * - Never confirmed (e.g. created offline, still "Pending upload"): kept,
 *   and enqueued as a `create` operation so the next sync retry actually
 *   uploads them instead of sitting in the queue forever.
 * - Previously confirmed synced: the server no longer has it, which means
 *   it was deleted elsewhere (another device, or directly via the core).
 *   It is removed from the local cache so it does not live on forever as a
 *   permanent "Sync failed" entry; its id is returned in `removedRemotely`
 *   so the caller can tell the user what was removed.
 *
 * Contracts with a queued local edit keep that local version instead of
 * being overwritten by the server copy (#650). On failure the cache is kept
 * and the error returned.
 *
 * The list is fetched in pages (`limit`/`cursor`). Each page is merged into
 * the local cache as it arrives and the resume cursor is persisted, so an
 * interrupted refresh picks up where it left off instead of re-downloading
 * everything.
 */
export async function refreshContracts(): Promise<{
  contracts: WatchedContract[]
  error?: string
  removedRemotely?: WatchedContract[]
}> {
  if (!isApiConfigured()) {
    return { contracts: getContracts().map(normalizePreviousSecret) }
  }

  const saved = getContractSyncCursor()
  const fetched: WatchedContract[] = []
  const fetchedIds = new Set<string>(saved?.ids ?? [])
  let cursor: string | null | undefined = saved?.cursor ?? undefined
  let pages = 0
  // Only a listing read to the end can prove a contract is gone remotely.
  let complete = false

  // Snapshot of sync status before this refresh overwrites it, so we can
  // tell which local-only contracts were previously confirmed by the server.
  const statusesBefore = getSyncStatuses()

  try {
    for (;;) {
      // `limit: 1` returns after a single non-empty page, so progress can be
      // saved between requests.
      const page = await listContractsPaginated({
        limit: 1,
        pageSize: CONTRACTS_PAGE_LIMIT,
        cursor: cursor ?? undefined,
      })
      const items = page.contracts
      for (const c of items) {
        if (!fetchedIds.has(c.id)) {
          fetchedIds.add(c.id)
          fetched.push(c)
        }
      }
      // Persist progress after every page so a failure keeps what we have.
      setContractSyncCursor({
        cursor: page.nextCursor ?? null,
        ids: [...fetchedIds],
      })
      // Merge this page into the local cache immediately.
      const local = getContracts()
      const merged = new Map<string, WatchedContract>()
      for (const c of local) merged.set(c.id, normalizePreviousSecret(c))
      for (const c of fetched) merged.set(c.id, normalizePreviousSecret(c))
      replaceContracts([...merged.values()])
      items.forEach((c) => {
        setStatus(c.id, { state: 'synced', at: Date.now() })
      })

      pages += 1
      if (!page.nextCursor) {
        complete = true
        break
      }
      if (pages >= CONTRACTS_MAX_PAGES) break
      cursor = page.nextCursor
    }

    const queue = getSyncQueue()
    const local = getContracts()
    const localById = new Map(local.map((c) => [c.id, c]))
    // `fetchedIds` also covers pages fetched before an interrupted refresh was
    // resumed; `fetched` alone would make those look deleted on the server.
    const localOnly = local.filter((c) => !fetchedIds.has(c.id))
    const resumed = local.filter(
      (c) => fetchedIds.has(c.id) && !fetched.some((f) => f.id === c.id)
    )

    // Keep the local version of any remote contract with a queued change so
    // an unsent offline edit is not replaced by the server copy (#650).
    const merged = fetched.map((c) => {
      const pending = queue[c.id]
      const chosen = pending ? (localById.get(c.id) ?? pending.contract) : c
      return normalizePreviousSecret(chosen)
    })

    const neverConfirmed: WatchedContract[] = []
    const removedRemotely: WatchedContract[] = []
    const unlisted: WatchedContract[] = []
    for (const c of localOnly) {
      if (statusesBefore[c.id]?.state === 'synced') {
        if (!complete) {
          unlisted.push(c)
          continue
        }
        // Confirmed by the server before, now missing: deleted elsewhere.
        removedRemotely.push(c)
      } else {
        neverConfirmed.push(c)
      }
    }

    replaceContracts([
      ...resumed.map(normalizePreviousSecret),
      ...unlisted.map(normalizePreviousSecret),
      ...merged,
      ...neverConfirmed.map(normalizePreviousSecret),
    ])

    fetched.forEach((c) => {
      if (queue[c.id]) {
        setStatus(c.id, {
          state: 'error',
          error: 'Pending sync',
          at: Date.now(),
        })
        return
      }
      setStatus(c.id, { state: 'synced', at: Date.now() })
    })

    neverConfirmed.forEach((c) => {
      setStatus(c.id, {
        state: 'error',
        error: 'Pending upload',
        at: Date.now(),
      })
      // Enqueue as `create`, not `update` — the server has never seen this
      // contract, so retrying must POST rather than PUT (#373).
      if (!queue[c.id]) {
        updateQueue((q) => {
          q[c.id] = {
            op: 'create',
            contract: c,
            attempts: 0,
            nextAttemptAt: Date.now(),
          }
        })
      }
    })

    removedRemotely.forEach((c) => {
      setStatus(c.id, null)
      clearIdempotencyKey(c.id)
      updateQueue((q) => {
        delete q[c.id]
      })
    })

    setContractSyncCursor(null)
    return {
      contracts: getContracts(),
      removedRemotely: removedRemotely.length ? removedRemotely : undefined,
    }
  } catch (e) {
    // Keep the saved cursor so the next refresh resumes from here.
    return { contracts: getContracts(), error: errMsg(e) }
  }
}
