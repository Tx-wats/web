/**
 * Alert Read/Unread State Management (#458, #603)
 *
 * Stores a single `last_seen_at` timestamp per contract + network instead of
 * an unbounded list of alert IDs. Alerts with a timestamp newer than the
 * stored `last_seen_at` for their contract+network are considered unread.
 */

import { TXWATCH_KEYS } from './storageKeys'

export interface AlertReadStateEntry {
  last_seen_at: number
}

export type AlertReadStateMap = Record<string, AlertReadStateEntry>

export interface AlertLike {
  id?: string
  contractId?: string
  contract_id?: string
  network?: string
  timestamp?: number | string
  created_at?: number | string
  createdAt?: number | string
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined'
}

function entryKey(contractId: string, network: string): string {
  return `${network || 'unknown'}:${contractId}`
}

function getAlertContractId(alert: AlertLike): string | undefined {
  return alert.contractId ?? alert.contract_id
}

function getAlertTimestamp(alert: AlertLike): number {
  const raw = alert.timestamp ?? alert.created_at ?? alert.createdAt
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return parsed
  }
  return 0
}

export function getReadState(): AlertReadStateMap {
  if (!isBrowser()) return {}
  try {
    const raw = localStorage.getItem(TXWATCH_KEYS.READ_ALERTS)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: AlertReadStateMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        value &&
        typeof value === 'object' &&
        typeof (value as AlertReadStateEntry).last_seen_at === 'number' &&
        Number.isFinite((value as AlertReadStateEntry).last_seen_at)
      ) {
        result[key] = { last_seen_at: (value as AlertReadStateEntry).last_seen_at }
      }
    }
    return result
  } catch {
    return {}
  }
}

function saveReadState(state: AlertReadStateMap): boolean {
  if (!isBrowser()) return false
  try {
    localStorage.setItem(TXWATCH_KEYS.READ_ALERTS, JSON.stringify(state))
    return true
  } catch {
    // Quota exceeded or storage unavailable — fail gracefully.
    return false
  }
}

export function getLastSeenAt(contractId: string, network: string): number | undefined {
  const state = getReadState()
  return state[entryKey(contractId, network)]?.last_seen_at
}

/**
 * Mark all alerts for a contract+network as read by recording `last_seen_at`.
 * Defaults to the current time when no timestamp is supplied.
 */
export function markAlertsAsRead(
  contractId: string,
  network: string,
  timestamp: number = Date.now()
): void {
  if (!isBrowser() || !contractId) return
  const state = getReadState()
  const key = entryKey(contractId, network)
  const existing = state[key]?.last_seen_at ?? 0
  const next = Math.max(existing, timestamp)
  state[key] = { last_seen_at: next }
  saveReadState(state)
}

/**
 * Mark a single alert as read by advancing the contract+network `last_seen_at`
 * to at least the alert's timestamp.
 */
export function markAlertAsRead(alert: AlertLike): void {
  const contractId = getAlertContractId(alert)
  if (!contractId) return
  const ts = getAlertTimestamp(alert) || Date.now()
  markAlertsAsRead(contractId, alert.network ?? 'unknown', ts)
}

/**
 * Mark a batch of alerts as read, grouping by contract+network.
 */
export function markAllAlertsAsRead(alerts: AlertLike[]): void {
  if (!isBrowser() || !Array.isArray(alerts)) return
  const state = getReadState()
  let changed = false
  for (const alert of alerts) {
    const contractId = getAlertContractId(alert)
    if (!contractId) continue
    const key = entryKey(contractId, alert.network ?? 'unknown')
    const ts = getAlertTimestamp(alert) || Date.now()
    const existing = state[key]?.last_seen_at ?? 0
    const next = Math.max(existing, ts)
    if (next !== existing || !state[key]) {
      state[key] = { last_seen_at: next }
      changed = true
    }
  }
  if (changed) saveReadState(state)
}

export function isAlertUnread(alert: AlertLike): boolean {
  const contractId = getAlertContractId(alert)
  if (!contractId) return false
  const lastSeen = getLastSeenAt(contractId, alert.network ?? 'unknown')
  if (lastSeen === undefined) return true
  const ts = getAlertTimestamp(alert)
  if (!ts) return false
  return ts > lastSeen
}

export function getUnreadCount(contractId: string, network: string, alerts: AlertLike[]): number {
  if (!Array.isArray(alerts)) return 0
  const lastSeen = getLastSeenAt(contractId, network)
  let count = 0
  for (const alert of alerts) {
    if (getAlertContractId(alert) !== contractId) continue
    if ((alert.network ?? 'unknown') !== (network || 'unknown')) continue
    const ts = getAlertTimestamp(alert)
    if (lastSeen === undefined || ts > lastSeen) count++
  }
  return count
}

/**
 * Reset all stored read state. Used by the global reset action.
 */
export function resetReadState(): void {
  if (!isBrowser()) return
  try {
    localStorage.removeItem(TXWATCH_KEYS.READ_ALERTS)
  } catch {
    // Ignore storage errors on reset.
  }
}
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>