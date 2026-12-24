import { vi } from 'vitest'

/**
 * Shared mock for `@stellar/freighter-api`.
 *
 * Provides `WatchWalletChanges` alongside the other mocked exports so that
 * `hooks/useWalletState.ts` can construct it without crashing in tests.
 */
export const WatchWalletChanges = vi.fn().mockImplementation(() => ({
  watch: vi.fn(),
  stop: vi.fn(),
}))

export const isConnected = vi.fn()
export const getPublicKey = vi.fn()
export const getNetwork = vi.fn()
export const requestAccess = vi.fn()
export const setAllowed = vi.fn()

/**
 * Reset the module-level watcher mock between tests so watcher state does not
 * leak across test cases.
 */
export function resetFreighterApiMock() {
  WatchWalletChanges.mockClear()
  WatchWalletChanges.mockImplementation(() => ({
    watch: vi.fn(),
    stop: vi.fn(),
  }))
}

export default {
  WatchWalletChanges,
  isConnected,
  getPublicKey,
  getNetwork,
  requestAccess,
  setAllowed,
}
