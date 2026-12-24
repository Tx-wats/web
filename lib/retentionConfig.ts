/**
 * Shared alert-retention bounds (#367).
 *
 * Previously `storage.ts` defaulted retention to 90 days and rejected values
 * below 1, while `importSchema.normalizeSettings` defaulted to 30 and
 * accepted 0, and neither had an upper bound (so a restored backup could set
 * retention to e.g. 1e9 days). Centralizing these here keeps storage, import
 * normalization and the Settings UI in agreement.
 */

/** Default number of days alerts are retained when no value has been set. */
export const DEFAULT_RETENTION_DAYS = 90

/** Minimum number of days a user (or an imported backup) may set retention to. */
export const MIN_RETENTION_DAYS = 1

/** Maximum number of days retention may be set to (~10 years). */
export const MAX_RETENTION_DAYS = 3650

/** Clamp an arbitrary value to a valid retention day count, falling back to the default. */
export function normalizeRetentionDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_RETENTION_DAYS
  }
  const floored = Math.floor(value)
  if (floored < MIN_RETENTION_DAYS) return DEFAULT_RETENTION_DAYS
  return Math.min(floored, MAX_RETENTION_DAYS)
}
