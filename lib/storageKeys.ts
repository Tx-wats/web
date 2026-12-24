/**
 * Single registry of all storage keys used by the application.
 *
 * Every module that reads from or writes to `localStorage` should import its
 * keys from here instead of hard-coding strings. This keeps prefixes
 * consistent, prevents accidental collisions, and gives backup/export and
 * "reset app data" flows a single place to enumerate keys.
 */

/** Contracts tracked by the user. */
export const CONTRACTS_KEY = 'txwatch_contracts'

/** Alerts generated for tracked contracts. */
export const ALERTS_KEY = 'txwatch_alerts'

/** User preferences. */
export const PREFS_KEY = 'txwatch_prefs'

/** Last contract sync status. */
export const SYNC_STATUS_KEY = 'txwatch_sync_status'

/** Contract create/update operations waiting to be retried against the API. */
export const SYNC_QUEUE_KEY = 'txwatch_sync_queue'

/** Number of days to retain alerts. */
export const ALERT_RETENTION_DAYS_KEY = 'txwatch_alert_retention_days'

/** Maximum number of alerts kept per contract. */
export const ALERT_CAP_KEY = 'txwatch_alert_cap'

/**
 * Whether notifications are enabled.
 *
 * Migrated from the legacy colon-prefixed key `txwatch:notifications-enabled`.
 */
export const NOTIFICATIONS_KEY = 'txwatch_notifications_enabled'

/**
 * Public key of the connected Freighter wallet.
 *
 * Migrated from the legacy unprefixed key `freighter_public_key`.
 */
export const FREIGHTER_PUBLIC_KEY = 'txwatch_freighter_public_key'

/** Version of the persisted storage schema. */
export const STORAGE_VERSION_KEY = 'txwatch_storage_version'

/** Session key: last contract created by the user. */
export const LAST_CREATED_CONTRACT_KEY = 'txwatch_last_created_contract'

/** Session key: contract flagged as a duplicate. */
export const DUPLICATE_CONTRACT_KEY = 'txwatch_duplicate_contract'

/** Session key: in-progress draft on the "new contract" form. */
export const NEW_CONTRACT_DRAFT_KEY = 'txwatch_new_contract_draft'

/** Maximum number of alerts retained per contract (override of the built-in default). */
export const ALERT_CAP_KEY = 'txwatch_alert_cap'

/**
 * Prefix for quarantined copies of storage values that could not be parsed or
 * validated. Quarantine entries are named
 * `txwatch_corrupt_<key>_<timestamp>` so they can be discovered by backup and
 * "reset app data" flows.
 */
export const CORRUPT_KEY_PREFIX = 'txwatch_corrupt_'

/**
 * Builds the quarantine storage key for a corrupt value.
 *
 * @param key The original storage key whose value was corrupt.
 * @param timestamp Epoch milliseconds (or any unique suffix) identifying the copy.
 * @returns The quarantine key, e.g. `txwatch_corrupt_txwatch_contracts_1700000000000`.
 */
export function corruptKey(key: string, timestamp: number | string): string {
  return `${CORRUPT_KEY_PREFIX}${key}_${timestamp}`
}

/**
 * Returns true when the given storage key is a quarantine entry created by
 * {@link corruptKey}.
 */
export function isCorruptKey(key: string): boolean {
  return key.startsWith(CORRUPT_KEY_PREFIX)
}
 * Per-contract/network alert read state (last seen timestamp).
 *
 * Migrated from the legacy colon-prefixed key `txwatch:read_alerts`.
 */
export const READ_ALERTS_KEY = 'txwatch_read_alerts'

/**
 * Previous webhook signing secret, kept during the rotation grace period so
 * deliveries can be signed with both the old and new secrets.
 */
export const WEBHOOK_SECRET_PREVIOUS_KEY = 'txwatch_webhook_secret_previous'

/**
 * Expiry (epoch milliseconds) of the previous webhook signing secret. Once
 * this time has passed, the previous secret is no longer used for signing.
 */
export const WEBHOOK_SECRET_PREVIOUS_EXPIRES_AT_KEY =
  'txwatch_webhook_secret_previous_expires_at'

/** Session key: the API key entered in Settings (never persisted to localStorage). */
export const API_KEY_SESSION_KEY = 'txwatch_api_key'

/** Whether the user explicitly disconnected their Freighter wallet. */
export const USER_DISCONNECTED_KEY = 'txwatch_user_disconnected'

/** UI theme preference (dark/light). */
export const THEME_STORAGE_KEY = 'txwatch_theme'

/** Resume cursor for an interrupted paginated contracts refresh. */
export const CONTRACT_SYNC_CURSOR_KEY = 'txwatch_contract_sync_cursor'

/** Per-contract idempotency keys used by create retries (#654). */
export const IDEMPOTENCY_KEY = 'txwatch_idempotency_keys'

/**
 * Frozen list of every storage key managed by the application.
 *
 * Use this for backup/export and "reset app data" flows so that new keys are
 * automatically included.
 */
export const TXWATCH_KEYS = Object.freeze([
  CONTRACTS_KEY,
  ALERTS_KEY,
  PREFS_KEY,
  SYNC_STATUS_KEY,
  SYNC_QUEUE_KEY,
  ALERT_RETENTION_DAYS_KEY,
  ALERT_CAP_KEY,
  NOTIFICATIONS_KEY,
  FREIGHTER_PUBLIC_KEY,
  STORAGE_VERSION_KEY,
  LAST_CREATED_CONTRACT_KEY,
  DUPLICATE_CONTRACT_KEY,
  NEW_CONTRACT_DRAFT_KEY,
  API_KEY_SESSION_KEY,
  USER_DISCONNECTED_KEY,
  THEME_STORAGE_KEY,
  CONTRACT_SYNC_CURSOR_KEY,
  IDEMPOTENCY_KEY,
  READ_ALERTS_KEY,
  WEBHOOK_SECRET_PREVIOUS_KEY,
  WEBHOOK_SECRET_PREVIOUS_EXPIRES_AT_KEY,
] as const)

/**
 * Validates that a storage key string literal is registered in
 * {@link TXWATCH_KEYS}. Intended for use in tests to catch new `txwatch_`
 * keys that bypass the registry (see #369).
 */
export function isRegisteredTxWatchKey(key: string): boolean {
  return (TXWATCH_KEYS as readonly string[]).includes(key)
 * Lists every quarantine entry currently present in storage.
 *
 * Quarantine keys are dynamic (they embed a timestamp), so they cannot be
 * enumerated in {@link TXWATCH_KEYS}. Backup/export and "reset app data" flows
 * should combine this with {@link TXWATCH_KEYS} to cover all managed keys.
 *
 * @returns The quarantine keys found in storage, or an empty list when storage
 * is unavailable.
 */
export function listCorruptKeys(): string[] {
  const keys: string[] = []

  if (typeof window === 'undefined' || !window.localStorage) {
    return keys
  }

  const storage = window.localStorage

  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key !== null && isCorruptKey(key)) {
        keys.push(key)
      }
    }
  } catch {
    // Storage may be unavailable (e.g. privacy mode); return what we have.
  }

  return keys
}

/**
 * Mapping of legacy storage keys to their current equivalents.
 *
 * Used by {@link migrateLegacyStorageKeys} to move existing user data to the
 * new, consistently prefixed keys.
 */
const LEGACY_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'txwatch:notifications-enabled': NOTIFICATIONS_KEY,
  'txwatch:read_alerts': READ_ALERTS_KEY,
  freighter_public_key: FREIGHTER_PUBLIC_KEY,
  // Retention and alert-cap settings previously shared the literal key
  // "undefined" because of a missing export. Move that value to the
  // retention key so existing retention settings are preserved.
  undefined: ALERT_RETENTION_DAYS_KEY,
})

/**
 * Migrates legacy storage keys to their current equivalents.
 *
 * For each entry in {@link LEGACY_KEYS}, if the legacy key exists and the new
 * key does not, the value is copied to the new key. The legacy key is then
 * removed. This function is safe to call multiple times.
 *
 * @returns The list of legacy keys that were migrated.
 */
export function migrateLegacyStorageKeys(): string[] {
  const migrated: string[] = []

  if (typeof window === 'undefined' || !window.localStorage) {
    return migrated
  }

  const storage = window.localStorage

  for (const [legacyKey, newKey] of Object.entries(LEGACY_KEYS)) {
    let legacyValue: string | null = null

    try {
      legacyValue = storage.getItem(legacyKey)
    } catch {
      // Storage may be unavailable (e.g. privacy mode); skip this key.
      continue
    }

    if (legacyValue === null) {
      continue
    }

    try {
      // Only copy if the new key has not already been set, so we never
      // clobber data written by a newer version of the app.
      if (storage.getItem(newKey) === null) {
        storage.setItem(newKey, legacyValue)
      }
      storage.removeItem(legacyKey)
      migrated.push(legacyKey)
    } catch {
      // Ignore write failures (e.g. quota exceeded) and continue.
    }
  }

  return migrated
}
