// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlertPayload } from '@/types'
import {
  addAlert,
  getAllAlerts,
  getStorageSize,
  setMaxAlertsPerContract,
  writeItemWithPrune,
} from '../storage'

// #508: the size estimate behind the 90% quota guard is cached, so a write no
// longer re-reads every localStorage key.
const alert = (n: number): AlertPayload =>
  ({
    label: 'A',
    contract_id: 'CABC',
    network: 'testnet',
    rule_triggered: 'AnyTransaction',
    transaction_hash: `hash-${n}`,
    timestamp: Date.now() + n,
    horizon_link: 'https://example.com',
  }) as AlertPayload

// Full recount of localStorage, independent of the cached estimate.
const fullRecount = (): number => {
  let total = 0
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key === null) continue
    const value = localStorage.getItem(key) ?? ''
    total += key.length + value.length
  }
  return total
}

describe('storage size cache', () => {
  beforeEach(() => localStorage.clear())

  it('does not re-read every key on each write', () => {
    for (let i = 0; i < 20; i++)
      localStorage.setItem(`other_key_${i}`, 'x'.repeat(50))
    addAlert(alert(0)) // primes the cache
    const keySpy = vi.spyOn(Storage.prototype, 'key')
    for (let i = 1; i <= 10; i++) addAlert(alert(i))
    expect(keySpy).not.toHaveBeenCalled()
    keySpy.mockRestore()
  })

  it('still stores every alert after repeated writes', () => {
    for (let i = 0; i < 10; i++) addAlert(alert(i))
    expect(getAllAlerts()).toHaveLength(10)
  })

  it('recounts after localStorage is cleared', () => {
    addAlert(alert(0))
    localStorage.clear()
    const keySpy = vi.spyOn(Storage.prototype, 'key')
    addAlert(alert(1))
    addAlert(alert(2))
    expect(getAllAlerts()).toHaveLength(2)
    keySpy.mockRestore()
  })

  // #598: each entry must be counted exactly once.
  it('counts each entry exactly once', () => {
    localStorage.setItem('alpha', '12345') // 5 + 5 = 10
    localStorage.setItem('beta', 'abcdefghij') // 4 + 10 = 14
    localStorage.setItem('gamma', '') // 5 + 0 = 5
    expect(getStorageSize()).toBe(29)
    expect(getStorageSize()).toBe(fullRecount())
  })

  // #598: at 50% of the quota the estimate must not trigger alert trimming.
  it('does not trim alerts at 50% of the quota', () => {
    const quota = 5 * 1024 * 1024
    const target = Math.floor(quota / 2)
    // Fill with filler keys until we are near 50% of the quota.
    let fillerIndex = 0
    while (getStorageSize() < target - 1024) {
      localStorage.setItem(`filler_${fillerIndex++}`, 'x'.repeat(1024))
    }
    const before = getStorageSize()
    expect(before).toBeLessThanOrEqual(target)
    expect(before).toBeGreaterThan(target - 2048)

    for (let i = 0; i < 5; i++) addAlert(alert(i))
    expect(getAllAlerts()).toHaveLength(5)
  })

  // #599: contract writes must keep the cached size in sync with a recount.
  it('keeps the cached size in sync after contract saves', () => {
    const contract = (n: number) => ({
      contract_id: 'CABC',
      network: 'testnet',
      label: `Contract ${n}`,
      max_alerts: 10,
    })

    // Prime the cache.
    addAlert(alert(0))
    expect(getStorageSize()).toBe(fullRecount())

    // Several saves, including same-key overwrites.
    writeItemWithPrune('contracts', contract(1))
    expect(getStorageSize()).toBe(fullRecount())

    writeItemWithPrune('contracts', contract(1)) // overwrite, same key count
    expect(getStorageSize()).toBe(fullRecount())

    writeItemWithPrune('contracts', contract(2))
    expect(getStorageSize()).toBe(fullRecount())

    writeItemWithPrune('contracts', contract(2)) // overwrite again
    expect(getStorageSize()).toBe(fullRecount())

    setMaxAlertsPerContract('CABC', 25)
    expect(getStorageSize()).toBe(fullRecount())
  })
})