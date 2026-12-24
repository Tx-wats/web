import type { AlertPayload } from '@/types'
import { NOTIFICATIONS_KEY } from '@/lib/storageKeys'
import { getRuleMeta } from '@/lib/ruleMeta'
import { formatAmount } from '@/lib/format'
import { onTxWatchReset } from '@/lib/storage'

export const NOTIFY_THROTTLE_MS = 10000

/**
 * Background tabs poll at a slower cadence so notifications can still arrive
 * while the user is looking elsewhere. Polling cannot run when the browser is
 * closed; Web Push would be required for that (tracked as a follow-up).
 */
export const BACKGROUND_POLL_INTERVAL_MS = 120000

const LEADER_LOCK_NAME = 'txwatch:alert-poll-leader'

interface ContractNotificationState {
  lastNotifiedAt: number
  queuedAlerts: AlertPayload[]
  contractLabel: string
  contractPath: string
  network?: string
  timer: ReturnType<typeof setTimeout> | null
}

const notificationStateByContract = new Map<string, ContractNotificationState>()
let navigateToContract: ((path: string) => void) | null = null

// Drop queued/throttled per-contract notification state on a full reset
// (#368) so a stale timer or queued alert for a now-deleted contract can't
// fire a notification after "Reset app data".
onTxWatchReset(() => {
  for (const state of notificationStateByContract.values()) {
    if (state.timer) clearTimeout(state.timer)
  }
  notificationStateByContract.clear()
})

export function registerNotificationNavigation(
  navigate: (path: string) => void
): () => void {
  navigateToContract = navigate
  return () => {
    if (navigateToContract === navigate) navigateToContract = null
  }
}

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window
}

export function notificationsEnabled(): boolean {
  if (!notificationsSupported() || Notification.permission !== 'granted')
    return false
  try {
    return localStorage.getItem(NOTIFICATIONS_KEY) === '1'
  } catch {
    return false
  }
}

/** Opt in: requests permission, and stores the preference only if granted. */
export async function enableNotifications(): Promise<boolean> {
  if (!notificationsSupported()) return false
  const permission =
    Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission
  const ok = permission === 'granted'
  try {
    localStorage.setItem(NOTIFICATIONS_KEY, ok ? '1' : '0')
  } catch {}
  return ok
}

export function disableNotifications(): void {
  try {
    localStorage.setItem(NOTIFICATIONS_KEY, '0')
  } catch {}
}

/**
 * Elect a single leader tab for background polling (see #43). Uses the Web
 * Locks API when available so only one tab polls while hidden, avoiding
 * duplicate notifications. Falls back to allowing polling when unsupported.
 */
export async function acquireBackgroundPollLeader(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return true
  try {
    return await navigator.locks.request(
      LEADER_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => lock !== null
    )
  } catch {
    return true
  }
}

function ruleLabel(ruleType: string): string {
  try {
    return getRuleMeta(ruleType).label
  } catch {
    return ruleType
  }
}

function describeAlert(alert: AlertPayload): string {
  const parts: string[] = [ruleLabel(alert.rule_triggered)]
  if (alert.amount !== undefined && alert.amount !== null) {
    parts.push(formatAmount(alert.amount, alert.asset))
  }
  if (alert.function_name) {
    parts.push(alert.function_name)
  }
  return parts.join(' · ')
}

/** Slack mrkdwn control characters that must be escaped in user-supplied text. */
export function escapeSlackText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Discord rejects messages longer than this. */
export const DISCORD_MAX_MESSAGE_LENGTH = 2000
/** Slack rejects messages longer than this. */
export const SLACK_MAX_MESSAGE_LENGTH = 4000

export function truncateMessage(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  if (maxLength <= 1) return text.slice(0, Math.max(0, maxLength))
  return `${text.slice(0, maxLength - 1)}…`
}

export interface SlackMessagePayload {
  text: string
}

export interface DiscordMessagePayload {
  content: string
  allowed_mentions: { parse: [] }
}

/**
 * Build a Slack message for an alert. All interpolated text is escaped so a
 * hostile label cannot trigger mentions (`<!channel>`, `@everyone`) or inject
 * disguised links.
 */
export function summarizeAlertForSlack(
  alert: AlertPayload,
  contractLabel: string,
  network?: string
): SlackMessagePayload {
  const isMainnet = !network || network === 'mainnet'
  const networkPrefix = isMainnet ? '' : `[${escapeSlackText(network)}] `
  const text = `${networkPrefix}${escapeSlackText(contractLabel)}: ${escapeSlackText(
    describeAlert(alert)
  )}`
  return { text: truncateMessage(text, SLACK_MAX_MESSAGE_LENGTH) }
}

/**
 * Build a Discord message for an alert. `allowed_mentions.parse` is emptied so
 * no mention syntax in the content can ping anyone, and the content is capped
 * at Discord's 2,000 character limit.
 */
export function summarizeAlertForDiscord(
  alert: AlertPayload,
  contractLabel: string,
  network?: string
): DiscordMessagePayload {
  const isMainnet = !network || network === 'mainnet'
  const networkPrefix = isMainnet ? '' : `[${network}] `
  const content = `${networkPrefix}${contractLabel}: ${describeAlert(alert)}`
  return {
    content: truncateMessage(content, DISCORD_MAX_MESSAGE_LENGTH),
    allowed_mentions: { parse: [] },
  }
}

function showNotification(
  alerts: AlertPayload[],
  contractLabel: string,
  contractPath: string,
  network?: string
): void {
  const isMainnet = !network || network === 'mainnet'
  const networkPrefix = isMainnet ? '' : `[${network}] `
  const title =
    alerts.length === 1
      ? `${networkPrefix}New alert: ${contractLabel}`
      : `${networkPrefix}${alerts.length} new alerts: ${contractLabel}`
  const body =
    alerts.length === 1
      ? describeAlert(alerts[0])
      : `${alerts.length} transactions matched your rules`
  const n = new Notification(title, { body, tag: `txwatch:${contractPath}` })
  n.onclick = () => {
    window.focus()
    navigateToContract?.(contractPath)
  }
}

function flushQueuedAlerts(contractPath: string): void {
  const state = notificationStateByContract.get(contractPath)
  if (!state) return

  state.timer = null
  if (state.queuedAlerts.length === 0) return
  if (!notificationsEnabled()) {
    state.queuedAlerts = []
    return
  }

  const queued = state.queuedAlerts
  state.queuedAlerts = []
  state.lastNotifiedAt = Date.now()
  showNotification(
    queued,
    state.contractLabel,
    state.contractPath,
    state.network
  )
}

/** Notify per contract, delivering throttled alerts together after the cooldown. */
export function notifyNewAlerts(
  alerts: AlertPayload[],
  contractLabel: string,
  contractPath: string,
  now: number = Date.now(),
  network?: string
): boolean {
  if (alerts.length === 0 || !notificationsEnabled()) return false

  const state = notificationStateByContract.get(contractPath)
  if (!state || now - state.lastNotifiedAt >= NOTIFY_THROTTLE_MS) {
    const queuedAlerts = state?.queuedAlerts ?? []
    if (state?.timer) clearTimeout(state.timer)
    showNotification(
      [...queuedAlerts, ...alerts],
      contractLabel,
      contractPath,
      network
    )
    notificationStateByContract.set(contractPath, {
      lastNotifiedAt: now,
      queuedAlerts: [],
      contractLabel,
      contractPath,
      network,
      timer: null,
    })
    return true
  }

  state.queuedAlerts.push(...alerts)
  state.contractLabel = contractLabel
  if (network !== undefined) state.network = network
  if (!state.timer) {
    const remaining = Math.max(
      0,
      NOTIFY_THROTTLE_MS - (now - state.lastNotifiedAt)
    )
    state.timer = setTimeout(() => flushQueuedAlerts(contractPath), remaining)
  }
  return false
}

/** Test helper. */
export function resetNotificationThrottle(): void {
  for (const state of notificationStateByContract.values()) {
    if (state.timer) clearTimeout(state.timer)
  }
  notificationStateByContract.clear()
  navigateToContract = null
}
