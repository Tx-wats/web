import {
  WatchedContract,
  AlertPayload,
  AlertRule,
  Network,
  parseAlertRule,
} from '@/types'
import { HORIZON_URLS } from './stellar'
import { safeParseStorage, storageLogger } from './storageLogger'
import { isValidTimestamp } from './timestamp'
import {
  DEFAULT_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  normalizeRetentionDays,
} from './retentionConfig'
import {
  CONTRACTS_KEY,
  ALERTS_KEY,
  STORAGE_VERSION_KEY,
  ALERT_RETENTION_DAYS_KEY as RETENTION_KEY,
  ALERT_CAP_KEY,
  TXWATCH_KEYS,
} from './storageKeys'

const CURRENT_STORAGE_VERSION = 3
const STORAGE_EVENT = 'txwatch:storage'
const STORAGE_ERROR_EVENT = 'txwatch:storage-error'
const CORRUPT_KEY_PREFIX = 'txwatch_corrupt_'

const SUPPORTED_NETWORKS: readonly Network[] = ['mainnet', 'testnet', 'futurenet']

// Accessing `localStorage` itself (not just getItem/setItem) throws a
// SecurityError in browsers where storage access is blocked - e.g. Safari
// with "Block all cookies", some locked-down privacy modes, or storage
// accessed from a sandboxed iframe. Without this try/catch, every call site
// using `getStorage()` would crash the app instead of degrading to
// in-memory-only behavior.
function getStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined') return window.localStorage
    return (globalThis as unknown as { localStorage?: Storage }).localStorage
  } catch {
    return undefined
  }
}

// Pages (e.g. ContractsClient) read storage from their own `useEffect` on
// mount. That effect is not guaranteed to run after `StorageBootstrap`'s
// effect in all component-tree shapes, so a page could read pre-migration
// data on first load. To make this safe regardless of effect ordering, any
// module can register a migration runner here and every read/write path
// (`load`/`save`) ensures it has run - at most once - before touching
// storage.
let migrationRunner: (() => void) | null = null
let migrationsEnsured = false

export function registerMigrationRunner(fn: () => void): void {
  migrationRunner = fn
}

function ensureMigrationsRun(): void {
  if (migrationsEnsured) return
  migrationsEnsured = true
  migrationRunner?.()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSupportedNetwork(value: unknown): value is Network {
  return (
    typeof value === 'string' &&
    (SUPPORTED_NETWORKS as readonly string[]).includes(value)
  )
}

function isValidContract(value: unknown): value is WatchedContract {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.contract_id === 'string' &&
    isSupportedNetwork(value.network)
  )
}

function isValidAlert(value: unknown): value is AlertPayload {
  return (
    isRecord(value) &&
    typeof value.contract_id === 'string' &&
    isValidTimestamp(value.timestamp)
    typeof value.timestamp === 'number' &&
    (value.asset === undefined || typeof value.asset === 'string')
  )
}

function isValidEntry(key: string, value: unknown): boolean {
  if (key === CONTRACTS_KEY) return isValidContract(value)
  if (key === ALERTS_KEY) return isValidAlert(value)
  return true
}

export interface StorageErrorDetail {
  key: string
  reason: 'parse' | 'non-array' | 'invalid-entries'
  raw: string
  dropped?: number
  corruptKey?: string
}

function notifyStorageError(detail: StorageErrorDetail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<StorageErrorDetail>(STORAGE_ERROR_EVENT, { detail })
  )
}

// Subscribes to storage corruption/validation errors. Returns an unsubscribe
// function so handlers can be removed.
export function onStorageError(
  cb: (detail: StorageErrorDetail) => void
): () => void {
  if (typeof window === 'undefined') return () => {}

  const handle = (event: Event) => {
    const detail = (event as CustomEvent<StorageErrorDetail>).detail
    if (!detail) return
    cb(detail)
  }

  window.addEventListener(STORAGE_ERROR_EVENT, handle as EventListener)
  return () => {
    window.removeEventListener(STORAGE_ERROR_EVENT, handle as EventListener)
  }
}

// Copies the raw stored value to a quarantine key once, before the first
// overwrite, so recoverable data is not permanently lost.
function quarantineRawValue(
  storage: Storage,
  key: string,
  raw: string
): string | undefined {
  const prefix = `${CORRUPT_KEY_PREFIX}${key}_`
  try {
    for (let i = 0; i < storage.length; i++) {
      const existingKey = storage.key(i)
      if (!existingKey || !existingKey.startsWith(prefix)) continue
      if (storage.getItem(existingKey) === raw) return existingKey
    }
    const corruptKey = `${prefix}${Date.now()}`
    storage.setItem(corruptKey, raw)
    return corruptKey
  } catch {
    return undefined
  }
}

function load<T>(key: string): T[] {
  ensureMigrationsRun()
  const storage = getStorage()
  if (!storage) return []
  const raw = storage.getItem(key)
  const parsed = safeParseStorage<unknown>(key, [])
  if (!Array.isArray(parsed)) {
    const corruptKey =
      raw !== null ? quarantineRawValue(storage, key, raw) : undefined
    storageLogger.warn('storage: non-array value, resetting to []', {
      key,
      value: parsed,
    })
    notifyStorageError({
      key,
      reason: 'non-array',
      raw: raw ?? '',
      corruptKey,
    })
    return []
  }
  const valid = parsed.filter((entry) => isValidEntry(key, entry))
  if (valid.length < parsed.length) {
    const corruptKey =
      raw !== null ? quarantineRawValue(storage, key, raw) : undefined
    storageLogger.warn('storage: dropped malformed entries', {
      key,
      dropped: parsed.length - valid.length,
    })
    notifyStorageError({
      key,
      reason: 'invalid-entries',
      raw: raw ?? '',
      dropped: parsed.length - valid.length,
      corruptKey,
    })
  }
  return valid as T[]
}

const STORAGE_QUOTA_BYTES = 5 * 1024 * 1024
const MAX_ALERTS_PER_CONTRACT = 500
export const MAX_RULES_PER_CONTRACT = 20
const ALERTS_PRUNED_EVENT = 'txwatch:alerts-pruned'

export interface AlertPruneResult {
  prunedCount: number
  oldestPrunedTimestamp: number | null
}

const NO_PRUNE: AlertPruneResult = { prunedCount: 0, oldestPrunedTimestamp: null }

function notifyAlertsPruned(result: AlertPruneResult) {
  if (result.prunedCount <= 0) return
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<AlertPruneResult>(ALERTS_PRUNED_EVENT, { detail: result })
  )
}

function computePruneResult(
  original: AlertPayload[],
  kept: AlertPayload[]
): AlertPruneResult {
  if (kept.length >= original.length) return NO_PRUNE
  const keptSet = new Set(kept)
  let prunedCount = 0
  let oldestPrunedTimestamp: number | null = null
  for (const alert of original) {
    if (keptSet.has(alert)) continue
    prunedCount++
    if (
      oldestPrunedTimestamp === null ||
      alert.timestamp < oldestPrunedTimestamp
    ) {
      oldestPrunedTimestamp = alert.timestamp
    }
  }

export function getMaxAlertsPerContract(): number {
=======
  return { prunedCount, oldestPrunedTimestamp }
}

export function getMaxAlertsPerContract(): number {

export function getMaxAlertsPerContract(): number {
  return getAlertCap()
}

export function setMaxAlertsPerContract(cap: number): void {
  const storage = getStorage()
  if (!storage || !Number.isFinite(cap) || cap < 1) return
  try {
    setTrackedItem(storage, ALERT_CAP_KEY, String(Math.floor(cap)))
  } catch {
    // best effort
  }
}

export function getRetentionDays(): number {
  const raw = getStorage()?.getItem(RETENTION_KEY)
  return raw === null || raw === undefined
    ? DEFAULT_RETENTION_DAYS
    : normalizeRetentionDays(Number(raw))
}

export function setRetentionDays(days: number) {
  const storage = getStorage()
  if (!storage || !Number.isFinite(days) || days < MIN_RETENTION_DAYS) return
  setTrackedItem(
    storage,
    RETENTION_KEY,
    String(normalizeRetentionDays(days))
  )
  pruneOldAlerts()
}

function getAlertCap(): number {
  const raw = Number(getStorage()?.getItem(ALERT_CAP_KEY))
  return Number.isFinite(raw) && raw >= 1
    ? Math.floor(raw)
    : MAX_ALERTS_PER_CONTRACT
}

// #508: the estimate used to walk every localStorage key on each save. It is
// now cached and adjusted by the size delta of each tracked write. The cache is
// dropped when another tab writes (`storage` event), when TxWatch data is
// cleared, and whenever the number of keys no longer matches what was counted
// (for example after `localStorage.clear()`).
let cachedStorageSize: number | null = null
let cachedStorageLength = -1

function entrySize(key: string, value: string): number {
  return (key.length + value.length) * 2
}

function invalidateStorageSize() {
  cachedStorageSize = null
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', invalidateStorageSize)
}

function getStorageSize(): number {
  const storage = getStorage()
  if (!storage) return 0
  if (cachedStorageSize !== null && cachedStorageLength === storage.length) {
    return cachedStorageSize
  }
  let size = 0
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key) continue
    const value = storage.getItem(key)
    if (value !== null) {
      size += entrySize(key, value)
    }
  }
  cachedStorageSize = size
  cachedStorageLength = storage.length
  return size
}

/** Quota assumed for `txwatch_*` localStorage usage (#371). */
export const TXWATCH_STORAGE_QUOTA_BYTES = STORAGE_QUOTA_BYTES

/** Bytes used by a single localStorage key, or 0 if absent/unavailable. */
function getKeySize(key: string): number {
  const storage = getStorage()
  if (!storage) return 0
  const value = storage.getItem(key)
  if (value === null) return 0
  return entrySize(key, value)
}

export interface StorageUsageBreakdown {
  /** Bytes used by the contracts cache. */
  contractsBytes: number
  /** Bytes used by alert history. */
  alertsBytes: number
  /** Total bytes used across all `txwatch_*` keys. */
  totalBytes: number
  /** Assumed total quota in bytes. */
  quotaBytes: number
}

/** Bytes used by TxWatch's own storage keys, broken out for the Settings page (#371). */
export function getStorageUsageBreakdown(): StorageUsageBreakdown {
  return {
    contractsBytes: getKeySize(CONTRACTS_KEY),
    alertsBytes: getKeySize(ALERTS_KEY),
    totalBytes: getStorageSize(),
    quotaBytes: STORAGE_QUOTA_BYTES,
  }
}

// Like `storage.setItem` (it throws the same way) but keeps the size cache in
// step with the write instead of forcing a full recount.
function setTrackedItem(storage: Storage, key: string, value: string) {
  const previous = storage.getItem(key)
  storage.setItem(key, value)
  if (cachedStorageSize !== null) {
    cachedStorageSize +=
      entrySize(key, value) - (previous !== null ? entrySize(key, previous) : 0)
    cachedStorageLength = storage.length
  }
}

export function pruneOldAlerts(): AlertPruneResult {
  const storage = getStorage()
  if (!storage) return NO_PRUNE
  const cutoff = Date.now() - getRetentionDays() * 24 * 60 * 60 * 1000
  const alerts = load<AlertPayload>(ALERTS_KEY)
  const withinRetention = alerts.filter((a) => a.timestamp >= cutoff)
  const pruned = capAlertsPerContract(withinRetention)
  const result = computePruneResult(alerts, pruned)
  if (result.prunedCount > 0) {
    try {
      setTrackedItem(storage, ALERTS_KEY, JSON.stringify(pruned))
    } catch {
      // best effort
    }
    notifyAlertsPruned(result)
  }
  return result
}

function trimAlertsToRetention(): AlertPruneResult {
  const storage = getStorage()
  if (!storage) return NO_PRUNE
  const alerts = load<AlertPayload>(ALERTS_KEY)
  const cutoff = Date.now() - getRetentionDays() * 24 * 60 * 60 * 1000
  const withinRetention = alerts.filter((a) => a.timestamp >= cutoff)
  const trimmed = capAlertsPerContract(withinRetention)
  const result = computePruneResult(alerts, trimmed)
  if (result.prunedCount > 0) {
    try {
      setTrackedItem(storage, ALERTS_KEY, JSON.stringify(trimmed))
    } catch {
      // best effort
    }
    notifyAlertsPruned(result)
  }
  return result
}

function isQuotaError(err: unknown): boolean {
  const e = err as { name?: string; code?: number } | null
  return (
    !!e &&
    (e.name === 'QuotaExceededError' ||
      e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      e.code === 22 ||
      e.code === 1014)
  )
}

function writeItem(storage: Storage, key: string, value: string): boolean {
  try {
    setTrackedItem(storage, key, value)
    return true
  } catch (err) {
    if (!isQuotaError(err)) return false
  }
  trimAlertsToRetention()
  try {
    setTrackedItem(storage, key, value)
    return true
  } catch {
    return false
  }
}

function writeItemWithPrune(
  storage: Storage,
  key: string,
  value: string
): { ok: boolean; prune: AlertPruneResult } {
  try {
    setTrackedItem(storage, key, value)
    return { ok: true, prune: NO_PRUNE }
  } catch (err) {
    if (!isQuotaError(err)) return { ok: false, prune: NO_PRUNE }
  }
  const prune = trimAlertsToRetention()
  try {
    setTrackedItem(storage, key, value)
    return { ok: true, prune }
  } catch {
    return { ok: false, prune }
  }
}

function notifyChange(key: string) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(STORAGE_EVENT, { detail: { key } }))
}

function save<T>(key: string, data: T[]): boolean {
  const ok = saveInternal(key, data)
  if (ok) notifyChange(key)
  return ok
}

function saveInternal<T>(key: string, data: T[]): boolean {
  ensureMigrationsRun()
  const storage = getStorage()
  if (!storage) return false

  if (key === ALERTS_KEY) {
    const size = getStorageSize()
    if (size > STORAGE_QUOTA_BYTES * 0.9) {
      const original = data as unknown as AlertPayload[]
      const cutoff = Date.now() - getRetentionDays() * 24 * 60 * 60 * 1000
      const withinRetention = original.filter((a) => a.timestamp >= cutoff)
      const capped = capAlertsPerContract(withinRetention)
      const prune = computePruneResult(original, capped)
      data = capped as unknown as T[]
      if (prune.prunedCount > 0) notifyAlertsPruned(prune)
    }
    return writeItem(storage, key, JSON.stringify(data))
  }

  const { ok, prune } = writeItemWithPrune(storage, key, JSON.stringify(data))

  const size = getStorageSize()
  if (size > STORAGE_QUOTA_BYTES * 0.9) {
    trimAlertsToRetention()
  }
  return ok
}

function getStorageVersion(): number {
  const storage = getStorage()
  if (!storage) return CURRENT_STORAGE_VERSION
  const parsed = parseInt(storage.getItem(STORAGE_VERSION_KEY) ?? '0', 10)
  return Number.isFinite(parsed) ? parsed : 0
}

function setStorageVersion(version: number) {
  const storage = getStorage()
  if (!storage) return
  setTrackedItem(storage, STORAGE_VERSION_KEY, version.toString())
}

export function migrateStorage(migrations: Record<number, () => void>) {
  const currentVersion = getStorageVersion()
  for (let v = currentVersion + 1; v <= CURRENT_STORAGE_VERSION; v++) {
    if (migrations[v]) {
      migrations[v]()
    }
  }
  setStorageVersion(CURRENT_STORAGE_VERSION)
}

export function migrateContractsToV2() {
  const contracts = getContracts()
  const migrated = contracts.map((c) => ({
    ...c,
    enabled: c.enabled ?? true,
  }))
  save(CONTRACTS_KEY, migrated)
}

export function getContracts(): WatchedContract[] {
  return load<WatchedContract>(CONTRACTS_KEY).map((c) => ({
    ...c,
    rules: Array.isArray(c.rules)
      ? c.rules.map(parseAlertRule).filter((r): r is AlertRule => r !== null)
      : [],
  }))
}

export function getSupportedNetworks(): readonly Network[] {
  return SUPPORTED_NETWORKS
}

export function getContract(id: string): WatchedContract | undefined {
  return getContracts().find((c) => c.id === id)
}

export const WEBHOOK_SECRET_GRACE_MS = 24 * 60 * 60 * 1000

// Returns the previous webhook secret while it is still inside its grace
// window. Expired secrets are ignored (and treated as absent).
export function getPreviousWebhookSecret(
  contract: WatchedContract | undefined
): string | undefined {
  if (!contract || !contract.webhook_secret_previous) return undefined
  const expiresAt = contract.webhook_secret_previous_expires_at
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
    return undefined
  }
  if (Date.now() >= expiresAt) return undefined
  return contract.webhook_secret_previous
}

// Returns the grace-window expiry for the previous secret, or undefined when
// there is no active previous secret.
export function getWebhookSecretGraceExpiry(
  contract: WatchedContract | undefined
): number | undefined {
  if (!getPreviousWebhookSecret(contract)) return undefined
  return contract?.webhook_secret_previous_expires_at
}

// Rotates a contract's webhook secret: the current secret becomes the previous
// secret (valid for WEBHOOK_SECRET_GRACE_MS) and the new secret takes over.
export function rotateWebhookSecret(
  contractId: string,
  newSecret: string,
  graceMs: number = WEBHOOK_SECRET_GRACE_MS
): boolean {
  const contract = getContract(contractId)
  if (!contract) return false
  const now = Date.now()
  const updated: WatchedContract = {
    ...contract,
    webhook_secret: newSecret,
    webhook_secret_previous: contract.webhook_secret,
    webhook_secret_previous_expires_at: now + graceMs,
  }
  return saveContract(updated)
}

// Ends the grace period early by dropping the previous secret.
export function finishWebhookSecretRotation(contractId: string): boolean {
  const contract = getContract(contractId)
  if (!contract) return false
  const updated: WatchedContract = {
    ...contract,
    webhook_secret_previous: undefined,
    webhook_secret_previous_expires_at: undefined,
  }
  return saveContract(updated)
}

export function getNetworkDistribution(): Record<Network, number> {
  return getContracts().reduce(
    (counts, contract) => {
      if (!isSupportedNetwork(contract.network)) return counts
      counts[contract.network] = (counts[contract.network] ?? 0) + 1
      return counts
    },
    {} as Record<Network, number>
  )
}

function getContractByIdAndNetwork(
  contractId: string,
  network: string
): WatchedContract | undefined {
  return getContracts().find(
    (c) => c.contract_id === contractId && c.network === network
  )
}

export class DuplicateContractError extends Error {
  constructor(contractId: string, network: string) {
    super(`Contract ${contractId} is already registered on ${network}`)
    this.name = 'DuplicateContractError'
  }
}

export class MaxRulesPerContractError extends Error {
  constructor(contractId: string, count: number, max: number) {
    super(
      `Contract ${contractId} has ${count} rules — maximum of ${max} rules per contract is allowed. Remove some rules before adding more.`
    )
    this.name = 'MaxRulesPerContractError'
  }
}

export function addContract(contract: WatchedContract) {
  if (getContractByIdAndNetwork(contract.contract_id, contract.network)) {
    throw new DuplicateContractError(contract.contract_id, contract.network)
  }
  saveContract(contract)
}

export function replaceContracts(list: WatchedContract[]): boolean {
  const normalized = list.map((c) => ({ ...c, enabled: c.enabled ?? true }))

  // Reject duplicates and rule-limit violations within the incoming list.
  const seen = new Set<string>()
  for (const c of normalized) {
    const key = `${c.contract_id}::${c.network}`
    if (seen.has(key)) {
      throw new DuplicateContractError(c.contract_id, c.network)
    }
    seen.add(key)
    if (Array.isArray(c.rules) && c.rules.length > MAX_RULES_PER_CONTRACT) {
      throw new MaxRulesPerContractError(c.id, c.rules.length, MAX_RULES_PER_CONTRACT)
    }
  }

  return save(CONTRACTS_KEY, normalized)
}

export function saveContract(contract: WatchedContract): boolean {
  const contracts = getContracts()

  const duplicate = contracts.find(
    (c) =>
      c.contract_id === contract.contract_id &&
      c.network === contract.network &&
      c.id !== contract.id
  )
  if (duplicate) {
    throw new DuplicateContractError(contract.contract_id, contract.network)
  }

  if (Array.isArray(contract.rules) && contract.rules.length > MAX_RULES_PER_CONTRACT) {
    throw new MaxRulesPerContractError(contract.id, contract.rules.length, MAX_RULES_PER_CONTRACT)
  }

  const updated = {
    ...contract,
    enabled: contract.enabled ?? true,
    updated_at: Date.now(),
  }
  const index = contracts.findIndex((c) => c.id === contract.id)
  if (index === -1) {
    return save(CONTRACTS_KEY, [...contracts, updated])
  }
  const next = contracts.slice()
  next[index] = updated
  return save(CONTRACTS_KEY, next)
}

export function deleteContract(id: string) {
  const contract = getContract(id)
  save(
    CONTRACTS_KEY,
    getContracts().filter((c) => c.id !== id)
  )
  if (contract) {
    // Scope the delete to this contract's network — `contract_id` (the
    // on-chain address) can be watched on multiple networks, and a plain
    // `deleteAlerts` wiped alert history for all of them (#363).
    deleteAlertsByNetwork(contract.contract_id, contract.network)
  }
}

export function deleteAlertsByNetwork(contractId: string, network: string) {
  const alerts = load<AlertPayload>(ALERTS_KEY)
  save(
    ALERTS_KEY,
    alerts.filter(
      (a) => !(a.contract_id === contractId && a.network === network)
    )
  )
}

// Persists a full alert list (used by the import flow to restore a backup).
export function replaceAlerts(alerts: AlertPayload[]): boolean {
  const valid = alerts.filter((a) => isValidAlert(a))
  if (valid.length < alerts.length) {
    storageLogger.warn('storage: dropped malformed alerts on replace', {
      key: ALERTS_KEY,
      dropped: alerts.length - valid.length,
    })
  }
  return save(ALERTS_KEY, valid)
}

// Rewrites `contract_id` on every alert matching `oldContractId` (optionally
// scoped to a network) so alert history survives when an imported contract is
// re-keyed under a new on-chain contract id.
export function rekeyAlerts(
  oldContractId: string,
  newContractId: string,
  network?: string
): boolean {
  if (oldContractId === newContractId) return true
  const alerts = load<AlertPayload>(ALERTS_KEY)
  let changed = false
  const next = alerts.map((a) => {
    if (a.contract_id !== oldContractId) return a
    if (network !== undefined && a.network !== network) return a
    changed = true
    return { ...a, contract_id: newContractId }
  })
  if (!changed) return true
  return save(ALERTS_KEY, next)
}

export function deleteAlert(alertId: string) {
  const alerts = load<AlertPayload & { id?: string }>(ALERTS_KEY)
  save(
    ALERTS_KEY,
    alerts.filter((a) => a.id !== alertId)
  )
}

export function getAllAlerts(): AlertPayload[] {
  return load<AlertPayload>(ALERTS_KEY).sort(
    (a, b) => b.timestamp - a.timestamp
  )
}

export function getAlerts(contractId?: string): AlertPayload[] {
  const all = load<AlertPayload>(ALERTS_KEY)
  const filtered = contractId
    ? all.filter((a) => a.contract_id === contractId)
    : all
  return filtered.sort((a, b) => b.timestamp - a.timestamp)
}

export function getLatestAlert(contractId: string): AlertPayload | undefined {
  return getAlerts(contractId)[0]
}

export function seedMockAlerts(
  contractId: string,
  network: Network,
  count = 5
): void {
  const now = Date.now()
  for (let index = count - 1; index >= 0; index--) {
    const sequence = index + 1
    const hash = Array.from({ length: 64 }, () =>
      Math.floor(Math.random() * 16).toString(16)
    ).join('')
    addAlert({
      label: `Mock Alert ${sequence}`,
      contract_id: contractId,
      network,
      rule_triggered: 'AnyTransaction',
      transaction_hash: hash,
      amount: 10 + index * 5,
      timestamp: now - index * 15 * 60 * 1000,
      horizon_link: `${HORIZON_URLS[network]}/transactions/${hash}`,
    })
  }
}

export function exportAllStorageData(): Record<string, string> {
  const storage = getStorage()
  const data: Record<string, string> = {}
  if (!storage) return data
  for (const key of TXWATCH_KEYS) {
    const value = storage.getItem(key)
    if (value !== null) data[key] = value
  }
  return data
}

/** Fired on window in this tab when TxWatch data is reset (#368). */
export const TXWATCH_RESET_EVENT = 'txwatch:reset'

/**
 * Written then immediately removed from localStorage to trigger a native
 * cross-tab `storage` event, so other open tabs can react to a reset (#368).
 */
const RESET_BROADCAST_KEY = 'txwatch_reset_broadcast'

export function clearTxWatchStorage(keys: string[] = TXWATCH_KEYS): void {
  const targets = keys.filter((key) => TXWATCH_KEYS.includes(key))
  invalidateStorageSize()
  const stores: Storage[] = []
  try {
    if (typeof window !== 'undefined') {
      stores.push(window.localStorage, window.sessionStorage)
    } else {
      const g = globalThis as unknown as {
        localStorage?: Storage
        sessionStorage?: Storage
      }
      if (g.localStorage) stores.push(g.localStorage)
      if (g.sessionStorage) stores.push(g.sessionStorage)
    }
  } catch {
    // Storage access blocked (e.g. SecurityError) - nothing to clear.
  }
  for (const storage of stores) {
    for (const key of targets) {
      try {
        storage.removeItem(key)
      } catch {
        // best effort
      }
    }
  }

  if (typeof window !== 'undefined') {
    // Same-tab listeners (sync queue, notification state, the page itself).
    window.dispatchEvent(new Event(TXWATCH_RESET_EVENT))
    // Cross-tab listeners: removing the key right after setting it still
    // fires a native `storage` event in every *other* tab on this origin.
    try {
      window.localStorage.setItem(RESET_BROADCAST_KEY, String(Date.now()))
      window.localStorage.removeItem(RESET_BROADCAST_KEY)
    } catch {
      // best effort
    }
  }
}

/**
 * Subscribe to a TxWatch data reset, in this tab and in other open tabs.
 * Returns an unsubscribe function.
 */
export function onTxWatchReset(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handleReset = () => callback()
  const handleStorage = (e: StorageEvent) => {
    if (e.key === RESET_BROADCAST_KEY) callback()
  }
  window.addEventListener(TXWATCH_RESET_EVENT, handleReset)
  window.addEventListener('storage', handleStorage)
  return () => {
    window.removeEventListener(TXWATCH_RESET_EVENT, handleReset)
    window.removeEventListener('storage', handleStorage)
  }
}

export function addAlert(
  alert: AlertPayload | (AlertPayload & { contractId?: string; id?: string })
) {
  const normalizedAlert = {
    ...alert,
    contract_id:
      alert.contract_id ?? (alert as { contractId?: string }).contractId,
  }
  const all = [...load<AlertPayload>(ALERTS_KEY), normalizedAlert]

  // Only the contract of the newly added alert can newly exceed the cap;
  // every other contract was already capped on a previous call.  Trim only
  // that contract's oldest overflow instead of rebuilding counts for all
  // contracts on every addAlert call (was O(n log n) full regroup+sort).
  const cap = getAlertCap()
  const key = `${normalizedAlert.contract_id}::${normalizedAlert.network ?? ''}`
  let contractCount = 0
  for (const a of all) {
    if (`${a.contract_id}::${a.network ?? ''}` === key) contractCount++
  }

  let capped = all
  if (contractCount > cap) {
    const overflow = contractCount - cap
    const contractIdx = all
      .map((a, i) => ({ a, i }))
      .filter(({ a }) => `${a.contract_id}::${a.network ?? ''}` === key)
      .sort(({ a: x }, { a: y }) => x.timestamp - y.timestamp) // oldest first
    const drop = new Set(contractIdx.slice(0, overflow).map(({ i }) => i))
    capped = all.filter((_, i) => !drop.has(i))
  }

  save(ALERTS_KEY, capped)
  if (!isValidAlert(normalizedAlert)) {
    storageLogger.warn('storage: rejected invalid alert', {
      key: ALERTS_KEY,
      contract_id: normalizedAlert.contract_id,
    })
    return normalizedAlert
  }
  const key = `${normalizedAlert.contract_id}::${normalizedAlert.network ?? ''}`
  const cap = getMaxAlertsPerContract()
  const storage = getStorage()

  // #366: this used to read `existing` once and write it back later, so a
  // concurrent write from another tab landing in that window was silently
  // overwritten. Re-check the raw value right before writing and retry with
  // a fresh read if another tab changed it meanwhile.
  const MAX_ATTEMPTS = 5
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rawBefore = storage?.getItem(ALERTS_KEY) ?? null
    const existing = load<AlertPayload>(ALERTS_KEY)
    const sameContract = existing.filter(
      (a) => `${a.contract_id}::${a.network ?? ''}` === key
    )
    const newest = sameContract
      .slice()
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, cap - 1)
    const nextAlerts = [...others, ...newest, normalizedAlert]
    save(ALERTS_KEY, nextAlerts)
    // This per-contract cap trims `sameContract` down to `newest`, which is
    // a prune just like trimAlertsToRetention/pruneOldAlerts - subscribers
    // to the alerts-pruned event (e.g. UI showing "N alerts pruned") must
    // be notified here too, not just via the generic storage-change event.
    const prune = computePruneResult(sameContract, newest)
    if (prune.prunedCount > 0) notifyAlertsPruned(prune)
  } else {
    save(ALERTS_KEY, [...existing, normalizedAlert])

    // Only trim the overflowing contract group instead of rebuilding counts
    // over every alert on each call.
    let next: AlertPayload[]
    if (sameContract.length >= cap) {
      const others = existing.filter(
        (a) => `${a.contract_id}::${a.network ?? ''}` !== key
      )
      const newest = sameContract
        .slice()
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, cap - 1)
      next = [...others, ...newest, normalizedAlert]
    } else {
      next = [...existing, normalizedAlert]
    }

    const rawAfter = storage?.getItem(ALERTS_KEY) ?? null
    if (storage && rawAfter !== rawBefore && attempt < MAX_ATTEMPTS - 1) {
      // Another tab wrote in between our read and our write — retry against
      // the newer data instead of clobbering it.
      continue
    }
    save(ALERTS_KEY, next)
    return normalizedAlert
  }
  return normalizedAlert
}

// Batched version of `addAlert` (#364): writes a whole page of new alerts in
// a single read-modify-write instead of one localStorage round trip per
// alert, which is what made syncing a page of N alerts cost N full writes.
export function addAlerts(
  alerts: (AlertPayload | (AlertPayload & { contractId?: string; id?: string }))[]
): AlertPayload[] {
  if (alerts.length === 0) return []
  if (alerts.length === 1) return [addAlert(alerts[0])]

  const normalized = alerts.map((alert) => ({
    ...alert,
    contract_id:
      alert.contract_id ?? (alert as { contractId?: string }).contractId,
  })) as AlertPayload[]
  const cap = getMaxAlertsPerContract()
  const storage = getStorage()

  const MAX_ATTEMPTS = 5
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rawBefore = storage?.getItem(ALERTS_KEY) ?? null
    const existing = load<AlertPayload>(ALERTS_KEY)
    const merged = capAlertsPerContract([...existing, ...normalized], cap)

    const rawAfter = storage?.getItem(ALERTS_KEY) ?? null
    if (storage && rawAfter !== rawBefore && attempt < MAX_ATTEMPTS - 1) {
      continue
    }
    save(ALERTS_KEY, merged)
    return normalized
  }
  return normalized
}

function capAlertsPerContract(
  alerts: AlertPayload[],
  capOverride?: number
): AlertPayload[] {
  const cap = capOverride ?? getAlertCap()
  const groups = new Map<string, AlertPayload[]>()
  for (const alert of alerts) {
    const key = `${alert.contract_id}::${alert.network ?? ''}`
    const group = groups.get(key)
    if (group) group.push(alert)
    else groups.set(key, [alert])
  }

  const kept = new Set<AlertPayload>()
  for (const group of groups.values()) {
    if (group.length <= cap) {
      for (const alert of group) kept.add(alert)
      continue
    }
    const newest = group
      .slice()
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, cap)
    for (const alert of newest) kept.add(alert)
  }

  return alerts.filter((alert) => kept.has(alert))
}

// Subscribes to changes for a given storage key. Fires for same-tab writes
// (via the `txwatch:storage` CustomEvent dispatched by notifyChange) and for
// cross-tab writes (via the native `storage` event). Returns an unsubscribe fn.
function subscribeToKey(key: string, cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {}

  const handleCustom = (event: Event) => {
    const detail = (event as CustomEvent<{ key?: string }>).detail
    if (!detail || detail.key === key) cb()
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) cb()
  }

  window.addEventListener(STORAGE_EVENT, handleCustom as EventListener)
  window.addEventListener('storage', handleStorage)

  return () => {
    window.removeEventListener(STORAGE_EVENT, handleCustom as EventListener)
    window.removeEventListener('storage', handleStorage)
  }
}

export function onAlertsChange(cb: () => void): () => void {
  return subscribeToKey(ALERTS_KEY, cb)
}

export function onContractsChange(cb: () => void): () => void {
  return subscribeToKey(CONTRACTS_KEY, cb)
}

// Subscribes to alert-pruning notifications. Fires whenever retention or quota
// trimming drops alerts so the UI can surface a toast/banner. Returns an
// unsubscribe fn.
export function onAlertsPruned(
  cb: (result: AlertPruneResult) => void
): () => void {
  if (typeof window === 'undefined') return () => {}

  const handle = (event: Event) => {
    const detail = (event as CustomEvent<AlertPruneResult>).detail
    if (!detail) return
    cb(detail)
  }

  window.addEventListener(ALERTS_PRUNED_EVENT, handle as EventListener)
  return () => {
    window.removeEventListener(ALERTS_PRUNED_EVENT, handle as EventListener)
  }
}

// Counts alerts recorded since local midnight across all contracts.
export function getTodayAlertCount(): number {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const startOfDay = midnight.getTime()
  return load<AlertPayload>(ALERTS_KEY).filter((a) => a.timestamp >= startOfDay)
    .length
}

// Lists quarantined corrupt payloads so the UI can offer a download.
export function getCorruptStorageEntries(): Array<{
  key: string
  raw: string
}> {
  const storage = getStorage()
  if (!storage) return []
  const entries: Array<{ key: string; raw: string }> = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key || !key.startsWith(CORRUPT_KEY_PREFIX)) continue
    const raw = storage.getItem(key)
    if (raw !== null) entries.push({ key, raw })
  }
  return entries
}
