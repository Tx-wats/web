import type { AlertRule, Network, WatchedContract } from '@/types'
import {
  isAlertRuleType,
  isWebhookFormat,
  parseAlertRule,
  parseWebhookSecretPrevious,
  parseWebhookSecretPreviousExpiresAt,
  isValidAlertAsset,
  isWebhookFormat,
  parseAlertRule,
} from '@/types'
import { parseWebhookHeaders } from '@/lib/webhookHeaders'
import {
  isValidContractId,
  validateWebhookUrl,
  type WebhookUrlErrorCode,
} from '@/lib/stellar'
import { sanitizeAdminFunctionNames } from '@/lib/soroban'
import { generateId } from '@/lib/id'
import { validateThresholdNumber } from '@/lib/formatAmount'
import { validateAlertPayload } from '@/lib/alertSource'
import { DEFAULT_RETENTION_DAYS, normalizeRetentionDays } from '@/lib/retentionConfig'
import { isValidTimestamp } from '@/lib/timestamp'
import { MAX_RULES_PER_CONTRACT } from '@/lib/storage'

/** Export file format, aligned with WatchedContract (uses contract_id, not address). */
export interface ContractsSnapshot {
  version: 1
  exportedAt: string
  count: number
  contracts: WatchedContract[]
}

/** Notification preference persisted in settings. */
type NotificationPreference = 'all' | 'alerts' | 'none'

/** View preferences persisted in settings. */
interface ViewPreferences {
  theme?: string
  sortBy?: string
  filterNetwork?: Network | 'all'
  [key: string]: unknown
}

/** Settings persisted in localStorage and included in full backups. */
export interface BackupSettings {
  retentionDays: number
  notificationPreference: NotificationPreference
  viewPreferences: ViewPreferences
}

/** Full-backup file format including contracts, alert history and settings. */
export interface BackupSnapshotV2 {
  version: 2
  exportedAt: string
  contracts: WatchedContract[]
  alerts: AlertHistoryEntry[]
  settings: BackupSettings
}

/** Minimal alert-history entry shape used by backups. */
export interface AlertHistoryEntry {
  id?: string
  contract_id: string
  network?: Network
  timestamp: number
  [key: string]: unknown
}

interface ImportEntryError {
  index: number
  message: string
}

export interface ImportParseResult {
  contracts: WatchedContract[]
  errors: ImportEntryError[]
  alerts?: AlertHistoryEntry[]
  /** Number of restored alerts dropped because they failed validation. */
  skippedAlerts?: number
  settings?: BackupSettings
}

/** Maximum contract label length, shared by the forms and import/API validation. */
export const MAX_LABEL_LENGTH = 100

const NETWORKS: Network[] = ['mainnet', 'testnet', 'futurenet']

/** Maximum number of function names allowed per AdminCall rule. */
export const MAX_ADMIN_FUNCTION_NAMES = 20

/**
 * Validates and de-duplicates a list of function names using the shared
 * Soroban symbol rules (32-char limit, valid symbol characters).
 * Returns the cleaned list or an error message naming the rejected values.
 */
function normalizeFunctionNames(names: string[]): string[] | string {
  const { valid, invalid } = sanitizeAdminFunctionNames(names)
  if (invalid.length > 0) {
    return `invalid function name(s): ${invalid.map((n) => `"${n}"`).join(', ')}`
  }
  if (valid.length > MAX_ADMIN_FUNCTION_NAMES) {
    return `too many function names: maximum is ${MAX_ADMIN_FUNCTION_NAMES} per admin rule (got ${valid.length})`
  }
  return valid
}

export interface BuildSnapshotOptions {
  /** When true, webhook signing secrets are included in the export. */
  includeSecrets?: boolean
}

/**
 * Single source of truth for credential-bearing contract fields. Any field
 * listed here is removed (or, for header maps, value-stripped) from exports
 * unless secrets are explicitly included. Shared by JSON and CSV exports.
 */
export const CREDENTIAL_FIELDS = [
  'webhook_secret',
  'webhook_secret_previous',
  'webhook_headers',
  'webhookSecret',
  'webhookSecretPrevious',
  'webhookHeaders',
] as const

export type CredentialField = (typeof CREDENTIAL_FIELDS)[number]

const CREDENTIAL_FIELD_SET: ReadonlySet<string> = new Set(CREDENTIAL_FIELDS)

/** Header names whose values are credentials and must be blanked. */
const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
])

/**
 * Removes credential values from a contract while keeping header names so the
 * export shape stays stable. Used whenever secrets are excluded.
 */
export function stripContractCredentials<T extends object>(contract: T): T {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(contract)) {
    if (!CREDENTIAL_FIELD_SET.has(key)) {
      result[key] = value
      continue
    }
    if (key === 'webhook_headers' || key === 'webhookHeaders') {
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const stripped: Record<string, string> = {}
        for (const [headerName, headerValue] of Object.entries(
          value as Record<string, unknown>
        )) {
          stripped[headerName] = SENSITIVE_HEADER_NAMES.has(
            headerName.toLowerCase()
          )
            ? ''
            : typeof headerValue === 'string'
              ? headerValue
              : ''
        }
        result[key] = stripped
      }
      continue
    }
    // Scalar secrets (webhook_secret, webhook_secret_previous, ...) are dropped.
  }
  return result as T
}

/**
 * Builds a contracts-only export snapshot. Credential fields are stripped
 * unless `includeSecrets` is explicitly enabled, matching the CSV export
 * behaviour of never leaking secrets by default.
 */
export function buildSnapshot(
  contracts: WatchedContract[],
  options: BuildSnapshotOptions = {}
): ContractsSnapshot {
  const includeSecrets = options.includeSecrets === true
  const serialized = contracts.map((contract) =>
    includeSecrets ? contract : stripContractCredentials(contract)
  )
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    count: serialized.length,
    contracts: serialized,
  }
}

const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  retentionDays: DEFAULT_RETENTION_DAYS,
  notificationPreference: 'all',
  viewPreferences: {},
}

const NOTIFICATION_PREFERENCES: NotificationPreference[] = [
  'all',
  'alerts',
  'none',
]

/** Normalizes unknown settings input, falling back to defaults per field. */
export function normalizeSettings(input: unknown): BackupSettings {
  if (typeof input !== 'object' || input === null)
    return { ...DEFAULT_BACKUP_SETTINGS }
  const s = input as Record<string, unknown>
  const retentionDays =
    typeof s.retentionDays === 'number'
      ? normalizeRetentionDays(s.retentionDays)
      : DEFAULT_BACKUP_SETTINGS.retentionDays
  const notificationPreference = NOTIFICATION_PREFERENCES.includes(
    s.notificationPreference as NotificationPreference
  )
    ? (s.notificationPreference as NotificationPreference)
    : DEFAULT_BACKUP_SETTINGS.notificationPreference
  const viewPreferences =
    typeof s.viewPreferences === 'object' &&
    s.viewPreferences !== null &&
    !Array.isArray(s.viewPreferences)
      ? (s.viewPreferences as ViewPreferences)
      : { ...DEFAULT_BACKUP_SETTINGS.viewPreferences }
  return { retentionDays, notificationPreference, viewPreferences }
}

export interface BuildBackupOptions {
  /** When true, credential fields are included in the backup. */
  includeSecrets?: boolean
}

export function buildBackup(
  contracts: WatchedContract[],
  alerts: AlertHistoryEntry[],
  settings: BackupSettings,
  options: BuildBackupOptions = {}
): BackupSnapshotV2 {
  const includeSecrets = options.includeSecrets === true
  const serialized = contracts.map((contract) =>
    includeSecrets ? contract : stripContractCredentials(contract)
  )
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    contracts: serialized,
    alerts,
    settings: normalizeSettings(settings),
  }
}

/**
 * Validates a restored alert with the same rules as core alerts and keeps only
 * known fields; returns null when unusable.
 */
function validateAlertEntry(entry: unknown): AlertHistoryEntry | null {
  const payload = validateAlertPayload(entry)
  if (typeof payload === 'string') return null
  if (!isValidTimestamp(payload.timestamp)) return null
  if (!NETWORKS.includes(payload.network as Network)) return null
  const id = (entry as { id?: unknown }).id
  const result: AlertHistoryEntry = {
    label: payload.label,
    contract_id: payload.contract_id,
    network: payload.network as Network,
    rule_triggered: payload.rule_triggered,
    transaction_hash: payload.transaction_hash,
    timestamp: payload.timestamp,
    horizon_link: payload.horizon_link,
  }
  if (!result.contract_id) return null
  if (typeof id === 'string' && id) result.id = id
  if (payload.function_name !== undefined)
    result.function_name = payload.function_name
  if (payload.amount !== undefined) result.amount = payload.amount
  if (payload.is_test !== undefined) result.is_test = payload.is_test
  return result
}

function validateRule(rule: unknown): AlertRule | string {
  if (typeof rule !== 'object' || rule === null) return 'rule must be an object'
  const type = (rule as { type?: unknown }).type
  if (!isAlertRuleType(type)) return `unknown rule type "${String(type)}"`
  const parsed = parseAlertRule(rule)
  if (!parsed) {
    if (type === 'LargeTransfer') {
      const threshold = (rule as { threshold_xlm?: unknown }).threshold_xlm
      if (typeof threshold !== 'number') return 'threshold_xlm must be a number'
      const thresholdErr = validateThresholdNumber(threshold)
      if (thresholdErr !== null)
        return `invalid threshold_xlm: ${thresholdErr}`
      const asset = (rule as { asset?: unknown }).asset
      if (
        asset !== undefined &&
        (typeof asset !== 'string' || !isValidAlertAsset(asset))
      )
        return 'asset must be a code (1-12 letters/digits) or a token contract ID'
      return 'invalid LargeTransfer rule'
      const asset =
        typeof (rule as { asset?: unknown }).asset === 'string'
          ? (rule as { asset?: string }).asset
          : undefined
      const decimals =
        typeof (rule as { decimals?: unknown }).decimals === 'number'
          ? (rule as { decimals?: number }).decimals
          : undefined
      return `invalid threshold_xlm: ${validateThresholdNumber(threshold, asset, decimals) ?? 'must be a valid number'}`
    }
    if (type === 'AdminFunctionCalled') {
      const names = (rule as { function_names?: unknown }).function_names
      if (Array.isArray(names) && names.length === 0)
        return 'function_names must not be empty'
      return 'function_names must be an array of strings'
    }
    return 'function_name must be a non-empty string'
  }
  if (parsed.type === 'AdminFunctionCalled') {
    const normalized = normalizeFunctionNames(parsed.function_names)
    if (typeof normalized === 'string') return normalized
    return { ...parsed, function_names: normalized }
  }
  return parsed
}

/** Import error message for each blocking validateWebhookUrl code. */
const WEBHOOK_URL_IMPORT_ERRORS: Record<
  Exclude<WebhookUrlErrorCode, 'http_warning'>,
  string
> = {
  invalid_url: 'invalid webhook_url: must be a valid URL',
  credentials_in_url: 'invalid webhook_url: must not contain credentials',
  http_on_mainnet:
    'invalid webhook_url: http is not allowed on mainnet; use https',
  loopback_not_allowed:
    'invalid webhook_url: loopback addresses are not allowed',
  private_ip_not_allowed:
    'invalid webhook_url: private network addresses are not allowed',
  link_local_not_allowed:
    'invalid webhook_url: link-local addresses are not allowed',
}

/** Returns a normalized contract or an error message for a single entry. */
export function validateContractEntry(
  entry: unknown
): WatchedContract | string {
  if (typeof entry !== 'object' || entry === null)
    return 'entry must be an object'
  const e = entry as Record<string, unknown>
  if (typeof e.contract_id !== 'string' || !isValidContractId(e.contract_id))
    return 'invalid contract_id'
  if (!NETWORKS.includes(e.network as Network)) return 'invalid network'
  if (typeof e.webhook_url !== 'string')
    return 'invalid webhook_url: must be a string'
  const urlResult = validateWebhookUrl(e.webhook_url, e.network as Network)
  if (!urlResult.valid && urlResult.code && urlResult.code !== 'http_warning') {
    return WEBHOOK_URL_IMPORT_ERRORS[urlResult.code]
  }
  if (e.webhook_secret !== undefined && typeof e.webhook_secret !== 'string') {
    return 'webhook_secret must be a string'
  }
  if (e.webhook_format !== undefined && !isWebhookFormat(e.webhook_format)) {
    return 'invalid webhook_format: must be json, slack or discord'
  }
  const webhookHeaders = parseWebhookHeaders(e.webhook_headers)
  if (webhookHeaders === null) {
    return 'invalid webhook_headers: must be a map of up to 5 valid header names to values'
  }
  if (!Array.isArray(e.rules)) return 'rules must be an array'
  if (e.rules.length > MAX_RULES_PER_CONTRACT) {
    return `too many rules: maximum is ${MAX_RULES_PER_CONTRACT} per contract (got ${e.rules.length})`
  }
  const rules: AlertRule[] = []
  for (const rule of e.rules) {
    const result = validateRule(rule)
    if (typeof result === 'string') return result
    rules.push(result)
  }
  const trimmedLabel = typeof e.label === 'string' ? e.label.trim() : ''
  if (trimmedLabel.length > MAX_LABEL_LENGTH)
    return `label must be ${MAX_LABEL_LENGTH} characters or less`
  const now = Date.now()
  if (e.created_at !== undefined && !isValidTimestamp(e.created_at)) {
    return 'invalid created_at: timestamp is out of range'
  }
  if (e.updated_at !== undefined && !isValidTimestamp(e.updated_at)) {
    return 'invalid updated_at: timestamp is out of range'
  }
  const contract: WatchedContract = {
    id: typeof e.id === 'string' && e.id ? e.id : generateId(),
    label: trimmedLabel || e.contract_id,
    contract_id: e.contract_id,
    network: e.network as Network,
    rules,
    webhook_url: e.webhook_url,
    created_at:
      typeof e.created_at === 'number' && isValidTimestamp(e.created_at)
        ? e.created_at
        : now,
    updated_at:
      typeof e.updated_at === 'number' && isValidTimestamp(e.updated_at)
        ? e.updated_at
        : now,
  }
  if (typeof e.enabled === 'boolean') contract.enabled = e.enabled
  if (typeof e.webhook_secret === 'string' && e.webhook_secret.trim()) {
    contract.webhook_secret = e.webhook_secret.trim()
  }
  if (Object.keys(webhookHeaders).length > 0) {
    contract.webhook_headers = webhookHeaders
  }
  if (isWebhookFormat(e.webhook_format) && e.webhook_format !== 'json') {
    contract.webhook_format = e.webhook_format
  }
  const previousSecret = parseWebhookSecretPrevious(e.webhook_secret_previous)
  const previousExpiresAt = parseWebhookSecretPreviousExpiresAt(
    e.webhook_secret_previous_expires_at
  )
  if (
    previousSecret !== undefined &&
    previousExpiresAt !== undefined &&
    previousExpiresAt > now
  ) {
    contract.webhook_secret_previous = previousSecret
    contract.webhook_secret_previous_expires_at = previousExpiresAt
  }
  return contract
}

/**
 * Parses an export file. Accepts the v1 contracts-only format and the v2
 * full-backup format. Throws only when the file as a whole is unusable
 * (bad JSON / wrong envelope); per-entry problems are reported in `errors`.
 */
export function parseImport(json: string): ImportParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('Invalid JSON: cannot parse contract snapshot')
  }
  const isArray = Array.isArray(parsed)
  const envelope = isArray
    ? null
    : (parsed as { version?: unknown; contracts?: unknown } | null)
  const version = envelope?.version
  const list = isArray ? parsed : envelope?.contracts
  if (!Array.isArray(list) || (!isArray && version !== 1 && version !== 2)) {
    throw new Error(
      'Invalid snapshot format: expected { version: 1, contracts: [...] } or { version: 2, contracts, alerts, settings }'
    )
  }
  const contracts: WatchedContract[] = []
  const errors: ImportEntryError[] = []
  const seen = new Map<string, number>()
  list.forEach((entry, index) => {
    const result = validateContractEntry(entry)
    if (typeof result === 'string') {
      errors.push({ index, message: result })
      return
    }
    const key = `${result.network}:${result.contract_id}`
    const first = seen.get(key)
    if (first !== undefined) {
      errors.push({
        index,
        message: `duplicate of entry ${first} (same contract_id and network)`,
      })
      return
    }
    seen.set(key, index)
    contracts.push(result)
  })
  if (version !== 2) return { contracts, errors }

  const rawAlerts = (envelope as { alerts?: unknown }).alerts
  const alerts: AlertHistoryEntry[] = []
  let skippedAlerts = 0
  if (Array.isArray(rawAlerts)) {
    for (const entry of rawAlerts) {
      const result = validateAlertEntry(entry)
      if (result) alerts.push(result)
      else skippedAlerts++
    }
  }
  const settings = normalizeSettings(
    (envelope as { settings?: unknown }).settings
  )
  return { contracts, errors, alerts, skippedAlerts, settings }
}

export type ImportMode = 'merge' | 'replace'
export type DuplicateStrategy = 'skip' | 'overwrite'

export interface ImportPlan {
  toSave: WatchedContract[]
  toDeleteIds: string[]
  duplicates: WatchedContract[]
}

/** Duplicate = same contract_id + network as an existing contract. */
export function planImport(
  existing: WatchedContract[],
  incoming: WatchedContract[],
  mode: ImportMode,
  duplicates: DuplicateStrategy
): ImportPlan {
  const key = (c: WatchedContract) => `${c.network}:${c.contract_id}`
  const byKey = new Map(existing.map((c) => [key(c), c]))
  const dups: WatchedContract[] = []
  const toSave: WatchedContract[] = []
  for (const c of incoming) {
    const match = byKey.get(key(c))
    if (mode === 'merge' && match) {
      dups.push(c)
      if (duplicates === 'overwrite') toSave.push({ ...c, id: match.id })
    } else {
      toSave.push(c)
    }
  }
  const toDeleteIds = mode === 'replace' ? existing.map((c) => c.id) : []
  return { toSave, toDeleteIds, duplicates: dups }
}
