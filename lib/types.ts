export type WatchedContract = {
  id: string
  name: string
  address: string
  network: string
  notify: boolean
  createdAt: string
}

/** Maximum absolute value (in ms) representable by an ECMAScript Date. */
export const MAX_DATE_MS = 8.64e15

/** Timestamps more than this far in the future are rejected. */
export const MAX_FUTURE_MS = 24 * 60 * 60 * 1000

/**
 * Returns true when `value` is a finite number that can be converted to a
 * valid Date and is not more than 24 hours in the future.
 */
export function isValidTimestamp(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (Math.abs(value) > MAX_DATE_MS) return false
  if (value > Date.now() + MAX_FUTURE_MS) return false
  return true
}

export const SUPPORTED_NETWORKS = ['mainnet', 'testnet', 'futurenet'] as const

export type SupportedNetwork = (typeof SUPPORTED_NETWORKS)[number]

export function isSupportedNetwork(value: unknown): value is SupportedNetwork {
  return (
    typeof value === 'string' &&
    (SUPPORTED_NETWORKS as readonly string[]).includes(value)
  )
}