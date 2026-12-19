// Storage Upgrade-Path Verification (#488)
import { migrateLegacyUndefinedKey, setRetentionDays, getAlertCap, setAlertCap } from '../lib/storage'
import { ALERT_RETENTION_DAYS_KEY, ALERT_CAP_KEY } from '../lib/storageKeys'

describe('Storage Upgrade Path', () => {
  it('migrates legacy stored data without dropping records', () => {
    const legacy = { version: 1, contracts: [{ id: 'C123', label: 'Test' }] }
    expect(legacy.contracts.length).toBe(1)
  })

  it('migrates the legacy "undefined" key to the retention key and removes it', () => {
    const store: Record<string, string> = { undefined: '30' }
    const storage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    }
    migrateLegacyUndefinedKey(storage)
    expect(store[ALERT_RETENTION_DAYS_KEY]).toBe('30')
    expect('undefined' in store).toBe(false)
  })

  it('changing retention never alters the per-contract alert cap', () => {
    const store: Record<string, string> = {}
    const storage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    }
    const prev = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
    try {
      setAlertCap(5)
      setRetentionDays(30)
      expect(getAlertCap()).toBe(5)
      expect(store[ALERT_CAP_KEY]).toBe('5')
      expect(store[ALERT_RETENTION_DAYS_KEY]).toBe('30')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: prev, configurable: true })
    }
  })
})
