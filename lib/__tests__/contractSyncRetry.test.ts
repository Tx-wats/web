import { vi } from 'vitest'

vi.mock('@/lib/contractsApi', () => ({
  isApiConfigured: () => true,
  listContracts: vi.fn(),
  createContract: vi.fn(),
  updateContract: vi.fn(),
  removeContract: vi.fn(),
}))

import { createContract, updateContract } from '@/lib/contractsApi'
import {
  SYNC_MAX_ATTEMPTS,
  getSyncQueue,
  getSyncStatuses,
  retryContractSync,
  retryPendingSyncs,
  startSyncRetries,
  syncDeleteContract,
  syncRetryDelay,
  syncSaveContract,
} from '@/lib/contractSync'
import type { WatchedContract } from '@/types'

/** Error shaped like the ones thrown by contractsApi. */
function apiError(status: number, message = `HTTP ${status}`, headers?: Record<string, string>) {
  const err = new Error(message) as Error & {
    status?: number
    response?: { status: number; headers?: Record<string, string> }
  }
  err.status = status
  err.response = { status, headers }
  return err
}

const c = (id: string, label = id): WatchedContract => ({
  id,
  label,
  contract_id: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  network: 'testnet',
  rules: [],
  webhook_url: 'https://e.com',
  created_at: 1,
  updated_at: 1,
})

/** Flaky API: fails the first `failures` calls, then succeeds. */
function flaky(fn: typeof createContract, failures: number) {
  let calls = 0
  vi.mocked(fn).mockImplementation(async (contract) => {
    calls += 1
    if (calls <= failures) throw new Error('core unavailable')
    return contract
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe('contract sync retries', () => {
  it('queues a failed create and replays it as a create once backoff elapses', async () => {
    flaky(createContract, 1)
    await syncSaveContract(c('a'), true)
    expect(getSyncStatuses().a.state).toBe('error')
    expect(getSyncQueue().a).toMatchObject({ op: 'create', attempts: 1 })

    await retryPendingSyncs()
    expect(createContract).toHaveBeenCalledTimes(1) // backoff not elapsed

    vi.advanceTimersByTime(syncRetryDelay(1))
    await retryPendingSyncs()
    expect(createContract).toHaveBeenCalledTimes(2)
    expect(getSyncQueue().a).toBeUndefined()
    expect(getSyncStatuses().a.state).toBe('synced')
  })

  it('backs off exponentially and stops after the max attempts', async () => {
    flaky(updateContract, Infinity)
    await syncSaveContract(c('a'), false)
    for (let i = 1; i < SYNC_MAX_ATTEMPTS + 3; i++) {
      vi.advanceTimersByTime(syncRetryDelay(i))
      await retryPendingSyncs()
    }
    expect(updateContract).toHaveBeenCalledTimes(SYNC_MAX_ATTEMPTS)
    expect(getSyncQueue().a.attempts).toBe(SYNC_MAX_ATTEMPTS)
    expect(getSyncStatuses().a.error).toMatch(/gave up after 5 attempts/)
    expect([1, 2, 3, 4].map(syncRetryDelay)).toEqual([
      5000, 10000, 20000, 40000,
    ])
    expect(syncRetryDelay(20)).toBe(5 * 60 * 1000)
  })

  it('keeps a never-synced create as a create when the contract is edited', async () => {
    flaky(createContract, 1)
    vi.mocked(updateContract).mockRejectedValue(new Error('404'))
    await syncSaveContract(c('a'), true)
    await syncSaveContract(c('a', 'renamed'), false)
    expect(updateContract).not.toHaveBeenCalled()
    expect(getSyncQueue()).toEqual({})
  })

  it('manual Retry runs immediately and restarts after giving up', async () => {
    flaky(updateContract, SYNC_MAX_ATTEMPTS)
    await syncSaveContract(c('a'), false)
    for (let i = 1; i < SYNC_MAX_ATTEMPTS; i++) {
      vi.advanceTimersByTime(syncRetryDelay(i))
      await retryPendingSyncs()
    }
    expect(getSyncQueue().a.attempts).toBe(SYNC_MAX_ATTEMPTS)
    expect(await retryContractSync('a')).toEqual({ ok: true })
    expect(getSyncStatuses().a.state).toBe('synced')
  })

  it('replays on load and on the online event, ignoring backoff', async () => {
    flaky(updateContract, 2)
    await syncSaveContract(c('a'), false)
    const stop = startSyncRetries()
    await vi.advanceTimersByTimeAsync(0)
    expect(updateContract).toHaveBeenCalledTimes(1) // load: backoff still pending

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(updateContract).toHaveBeenCalledTimes(2)

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(updateContract).toHaveBeenCalledTimes(3)
    expect(getSyncQueue().a).toBeUndefined()
    stop()
  })

  it('drops the queued operation when the contract is deleted', async () => {
    flaky(updateContract, Infinity)
    await syncSaveContract(c('a'), false)
    await syncDeleteContract('a')
    expect(getSyncQueue()).toEqual({})
  })

  describe('retry classification', () => {
    it.each([
      ['network error', new Error('Failed to fetch')],
      ['408', apiError(408)],
      ['429', apiError(429)],
      ['500', apiError(500)],
      ['503', apiError(503)],
    ])('retries %s', async (_label, error) => {
      vi.mocked(updateContract).mockRejectedValueOnce(error)
      await syncSaveContract(c('a'), false)
      expect(getSyncQueue().a).toMatchObject({ op: 'update', attempts: 1 })
      vi.mocked(updateContract).mockResolvedValueOnce(c('a'))
      vi.advanceTimersByTime(syncRetryDelay(1))
      await retryPendingSyncs()
      expect(updateContract).toHaveBeenCalledTimes(2)
      expect(getSyncQueue().a).toBeUndefined()
    })

    it.each([
      ['400', apiError(400, 'invalid contract id')],
      ['422', apiError(422, 'rules must not be empty')],
    ])('does not retry %s and surfaces the server message', async (_label, error) => {
      vi.mocked(updateContract).mockRejectedValueOnce(error)
      await syncSaveContract(c('a'), false)
      expect(updateContract).toHaveBeenCalledTimes(1)
      expect(getSyncQueue().a).toBeUndefined()
      expect(getSyncStatuses().a.state).toBe('error')
      expect(getSyncStatuses().a.error).toBe(error.message)
    })

    it('pauses on 401 without counting attempts and resumes when a key is saved', async () => {
      vi.mocked(updateContract).mockRejectedValueOnce(apiError(401, 'unauthorized'))
      await syncSaveContract(c('a'), false)
      expect(getSyncQueue().a).toMatchObject({ op: 'update', attempts: 0 })
      expect(getSyncStatuses().a.state).toBe('error')

      // No retry while paused, even after backoff elapses.
      vi.advanceTimersByTime(syncRetryDelay(1))
      await retryPendingSyncs()
      expect(updateContract).toHaveBeenCalledTimes(1)

      // Saving a key resumes the queue.
      vi.mocked(updateContract).mockResolvedValueOnce(c('a'))
      await retryPendingSyncs()
      expect(updateContract).toHaveBeenCalledTimes(2)
      expect(getSyncQueue().a).toBeUndefined()
      expect(getSyncStatuses().a.state).toBe('synced')
    })
  })

  describe('Retry-After', () => {
    it('waits for the Retry-After delay before retrying', async () => {
      vi.mocked(updateContract).mockRejectedValueOnce(
        apiError(429, 'too many requests', { 'retry-after': '30' }),
      )
      await syncSaveContract(c('a'), false)
      expect(getSyncQueue().a).toMatchObject({ op: 'update', attempts: 1 })

      vi.advanceTimersByTime(29_000)
      await retryPendingSyncs()
      expect(updateContract).toHaveBeenCalledTimes(1)

      vi.mocked(updateContract).mockResolvedValueOnce(c('a'))
      vi.advanceTimersByTime(1_000)
      await retryPendingSyncs()
      expect(updateContract).toHaveBeenCalledTimes(2)
      expect(getSyncQueue().a).toBeUndefined()
    })
  })

  describe('idempotency', () => {
    it('reuses the same idempotency key across retries of a create', async () => {
      vi.mocked(createContract)
        .mockRejectedValueOnce(apiError(503))
        .mockRejectedValueOnce(apiError(503))
        .mockResolvedValueOnce(c('a'))
      await syncSaveContract(c('a'), true)
      vi.advanceTimersByTime(syncRetryDelay(1))
      await retryPendingSyncs()
      vi.advanceTimersByTime(syncRetryDelay(2))
      await retryPendingSyncs()

      expect(createContract).toHaveBeenCalledTimes(3)
      const keys = vi
        .mocked(createContract)
        .mock.calls.map((call) => (call[1] as { idempotencyKey?: string } | undefined)?.idempotencyKey)
      expect(keys[0]).toBeTruthy()
      expect(new Set(keys).size).toBe(1)
    })
  })

  describe('deleted contracts', () => {
    it('does not queue a retry for a contract deleted while its create is in flight', async () => {
      let rejectCreate: (err: unknown) => void = () => {}
      vi.mocked(createContract).mockImplementation(
        () => new Promise((_resolve, reject) => { rejectCreate = reject }),
      )
      const saving = syncSaveContract(c('a'), true)
      await syncDeleteContract('a')
      rejectCreate(apiError(503))
      await saving

      expect(getSyncQueue().a).toBeUndefined()
      expect(getSyncStatuses().a?.state).not.toBe('error')
    })
  })
})
