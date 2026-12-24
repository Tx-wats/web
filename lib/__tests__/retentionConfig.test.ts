import { normalizeSettings } from '../importSchema'
import {
  DEFAULT_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  normalizeRetentionDays,
} from '../retentionConfig'

describe('normalizeRetentionDays', () => {
  it('falls back to the default for non-numbers', () => {
    expect(normalizeRetentionDays('30')).toBe(DEFAULT_RETENTION_DAYS)
    expect(normalizeRetentionDays(undefined)).toBe(DEFAULT_RETENTION_DAYS)
    expect(normalizeRetentionDays(NaN)).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('falls back to the default below the minimum (including 0)', () => {
    expect(normalizeRetentionDays(0)).toBe(DEFAULT_RETENTION_DAYS)
    expect(normalizeRetentionDays(-5)).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('clamps values above the maximum', () => {
    expect(normalizeRetentionDays(1e9)).toBe(MAX_RETENTION_DAYS)
  })

  it('floors fractional values within range', () => {
    expect(normalizeRetentionDays(10.9)).toBe(10)
  })

  it('accepts the minimum', () => {
    expect(normalizeRetentionDays(MIN_RETENTION_DAYS)).toBe(MIN_RETENTION_DAYS)
  })
})

describe('normalizeSettings retention bounds (#367)', () => {
  it('rejects an out-of-range imported retentionDays instead of trusting the backup', () => {
    expect(normalizeSettings({ retentionDays: 1e9 }).retentionDays).toBe(
      MAX_RETENTION_DAYS
    )
    expect(normalizeSettings({ retentionDays: 0 }).retentionDays).toBe(
      DEFAULT_RETENTION_DAYS
    )
  })
})
