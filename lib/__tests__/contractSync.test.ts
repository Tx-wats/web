import { vi } from 'vitest'
import {
  syncSaveContract,
  syncDeleteContract,
  refreshContracts,
  getSyncStatuses,
  getSyncQueue,
  retryContractSync,
  onContractsChange,
} from '../contractSync'
import * as storage from '../storage'
import { getContracts } from '../storage'
import type { WatchedContract } from '@/types'

const c = (id: string): WatchedContract => ({
  id,
  label: id,
  contract_id: 'C' + 'A'.repeat(55),
  network: 'testnet',
  rules: [],
  webhook_url: 'https://e.com',
  created_at: 1,
  updated_at: 1,
})

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => vi.unstubAllEnvs())

describe('contractSync', () => {
  it('is localStorage-only when the API URL is empty', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '')
    const result = await syncSaveContract(c('a'), true)
    expect(result.localSaved).toBe(true)
    expect(getContracts()).toHaveLength(1)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns the local save result from saveContract', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '')
    const spy = vi.spyOn(storage, 'saveContract').mockReturnValue(false)
    const result = await syncSaveContract(c('a'), true)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(result.localSaved).toBe(false)
    spy.mockRestore()
  })

  it('POSTs new contracts and marks them synced', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
    await syncSaveContract(c('a'), true)
    expect((fetch as any).mock.calls[0][1].method).toBe('POST')
    expect(getSyncStatuses().a.state).toBe('synced')
  })

  it('#372: requests persistent storage after the first contract is saved', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '')
    const persist = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('navigator', { storage: { persist } })
    await syncSaveContract(c('a'), true)
    expect(persist).toHaveBeenCalledTimes(1)

    // Only requested once per session, not on every save.
    await syncSaveContract(c('b'), true)
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('records per-contract errors but keeps the local copy', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    ;(fetch as any).mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'boom',
    })
    await syncSaveContract(c('a'), false)
    expect(getContracts()).toHaveLength(1)
    expect(getSyncStatuses().a).toMatchObject({ state: 'error', error: 'boom' })
  })

  it('re-exports the storage-layer onContractsChange', () => {
    expect(onContractsChange).toBe(storage.onContractsChange)
  })

  it('refresh replaces the cache with the API list', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    await syncSaveContract(c('old'), true).catch(() => {})
    ;(fetch as any).mockResolvedValue({
      ok: true,
      json: async () => [c('new')],
    })
    const r = await refreshContracts()
    expect(r.contracts.map((x) => x.id)).toEqual(['new'])
  })

  it('refresh preserves remote updated_at values', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    const remote = { ...c('new'), updated_at: 12345 }
    ;(fetch as any).mockResolvedValue({ ok: true, json: async () => [remote] })
    const r = await refreshContracts()
    expect(r.contracts[0].updated_at).toBe(12345)
    expect(getContracts()[0].updated_at).toBe(12345)
  })

  it('refresh keeps local-only contracts as pending upload instead of deleting them', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
    await syncSaveContract(c('local'), true)
    ;(fetch as any).mockResolvedValue({
      ok: true,
      json: async () => [c('remote')],
    })
    const r = await refreshContracts()
    const ids = r.contracts.map((x) => x.id)
    expect(ids).toContain('local')
    expect(ids).toContain('remote')
    expect(getContracts().map((x) => x.id)).toContain('local')
    expect(r.pendingUpload?.map((x) => x.id)).toContain('local')
  })

  it('refresh keeps the cache on failure', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
    await syncSaveContract(c('a'), true)
    ;(fetch as any).mockRejectedValue(new Error('down'))
    const r = await refreshContracts()
    expect(r.error).toBe('down')
    expect(r.contracts).toHaveLength(1)
  })

  it('delete removes locally and calls DELETE', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
    await syncSaveContract(c('a'), true)
    await syncDeleteContract('a')
    expect(getContracts()).toHaveLength(0)
    expect((fetch as any).mock.calls.at(-1)[1].method).toBe('DELETE')
  })

  describe('conflict detection on update (#652)', () => {
    const serverCopy = { ...c('a'), label: 'server', updated_at: 200 }

    it('sends If-Match with the base updated_at on update', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockClear()
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      const headers = (fetch as any).mock.calls[0][1].headers
      expect(headers['If-Match']).toBe('"100"')
    })

    it('records a conflict state on 409 and keeps the local copy', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 409,
        text: async () => 'conflict',
        json: async () => serverCopy,
      })
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      expect(getSyncStatuses().a.state).toBe('conflict')
      expect(getContracts()[0].label).toBe('mine')
    })

    it('records a conflict state on 412', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 412,
        text: async () => 'precondition failed',
        json: async () => serverCopy,
      })
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      expect(getSyncStatuses().a.state).toBe('conflict')
    })

    it('resolves a conflict by keeping the local version', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 409,
        text: async () => 'conflict',
        json: async () => serverCopy,
      })
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await resolveConflict('a', 'mine')
      expect(getContracts()[0].label).toBe('mine')
      expect(getSyncStatuses().a.state).toBe('synced')
    })

    it('resolves a conflict by taking the server version', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 409,
        text: async () => 'conflict',
        json: async () => serverCopy,
      })
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      await resolveConflict('a', 'server')
      expect(getContracts()[0].label).toBe('server')
      expect(getContracts()[0].updated_at).toBe(200)
      expect(getSyncStatuses().a.state).toBe('synced')
    })

    it('exposes both versions for comparison', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await syncSaveContract(c('a'), true)
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 409,
        text: async () => 'conflict',
        json: async () => serverCopy,
      })
      await syncSaveContract(
        { ...c('a'), label: 'mine', updated_at: 100 },
        false
      )
      const status = getSyncStatuses().a
      expect(status.local?.label).toBe('mine')
      expect(status.server?.label).toBe('server')
    })
  })

  describe('delete during a slow create (#653)', () => {
    it('waits for a running create before sending DELETE', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      let releaseCreate!: (v: any) => void
      const createPromise = new Promise((r) => {
        releaseCreate = r
      })
      ;(fetch as any).mockImplementationOnce(() => createPromise)
      const save = syncSaveContract(c('a'), true)
      const del = syncDeleteContract('a')
      expect((fetch as any).mock.calls).toHaveLength(1)
      releaseCreate({ ok: true, json: async () => ({}) })
      await Promise.all([save, del])
      const methods = (fetch as any).mock.calls.map((x: any) => x[1].method)
      expect(methods).toEqual(['POST', 'DELETE'])
      expect(getContracts()).toHaveLength(0)
    })

    it('does not queue a retry when a slow create fails after local delete', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      let releaseCreate!: (v: any) => void
      const createPromise = new Promise((r) => {
        releaseCreate = r
      })
      ;(fetch as any).mockImplementationOnce(() => createPromise)
      const save = syncSaveContract(c('a'), true)
      const del = syncDeleteContract('a')
      releaseCreate({ ok: false, status: 500, text: async () => 'boom' })
      await Promise.all([save, del])
      expect(getContracts()).toHaveLength(0)
      expect(getSyncStatuses().a).toBeUndefined()
    })
  })

  describe('idempotent create (#654)', () => {
    it('sends a stable Idempotency-Key across retries', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockRejectedValueOnce(new Error('timeout'))
      ;(fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({}),
      })
      await syncSaveContract(c('a'), true)
      const keys = (fetch as any).mock.calls.map(
        (x: any) => x[1].headers['Idempotency-Key']
      )
      expect(keys[0]).toBeTruthy()
      expect(keys[0]).toBe(keys[1])
    })

    it('treats already-exists conflict as success and stores the server copy', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      const serverCopy = { ...c('a'), label: 'server', updated_at: 999 }
      ;(fetch as any).mockRejectedValueOnce(new Error('timeout'))
      ;(fetch as any).mockResolvedValueOnce({
        ok: false,
        status: 409,
        text: async () => 'already exists',
        json: async () => serverCopy,
      })
      await syncSaveContract(c('a'), true)
      expect(getSyncStatuses().a.state).toBe('synced')
      expect(getContracts()[0].label).toBe('server')
      expect(getContracts()[0].updated_at).toBe(999)
    })
  })

  describe('retry policy by status group (#655)', () => {
    it('fails fast on 400 with the server message', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => 'invalid rules',
      })
      await syncSaveContract(c('a'), true)
      expect((fetch as any).mock.calls).toHaveLength(1)
      expect(getSyncStatuses().a).toMatchObject({
        state: 'error',
        error: 'invalid rules',
      })
    })

    it('fails fast on 422 with the server message', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 422,
        text: async () => 'unprocessable',
      })
      await syncSaveContract(c('a'), true)
      expect((fetch as any).mock.calls).toHaveLength(1)
      expect(getSyncStatuses().a).toMatchObject({
        state: 'error',
        error: 'unprocessable',
      })
    })

    it('pauses on 401 without consuming attempts and resumes after key save', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => 'unauthorized',
      })
      await syncSaveContract(c('a'), true)
      expect((fetch as any).mock.calls).toHaveLength(1)
      expect(getSyncStatuses().a.state).toBe('paused')
      ;(fetch as any).mockClear()
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await resumeSync()
      expect(getSyncStatuses().a.state).toBe('synced')
    })

    it('honors Retry-After on 429', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'slow down',
        headers: {
          get: (h: string) => (h.toLowerCase() === 'retry-after' ? '2' : null),
        },
      })
      const start = Date.now()
      await syncSaveContract(c('a'), true)
      expect(Date.now() - start).toBeGreaterThanOrEqual(2000)
    })
    it('refresh follows cursors across multiple pages', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      const page1 = { items: [c('p1')], next_cursor: 'cur-1' }
      const page2 = { items: [c('p2')], next_cursor: 'cur-2' }
      const page3 = { items: [c('p3')], next_cursor: null }
      ;(fetch as any)
        .mockResolvedValueOnce({ ok: true, json: async () => page1 })
        .mockResolvedValueOnce({ ok: true, json: async () => page2 })
        .mockResolvedValueOnce({ ok: true, json: async () => page3 })
      const r = await refreshContracts()
      expect(r.contracts.map((x) => x.id).sort()).toEqual(['p1', 'p2', 'p3'])
      const urls = (fetch as any).mock.calls.map((call: any[]) =>
        String(call[0])
      )
      expect(urls[0]).toContain('limit=')
      expect(urls[1]).toContain('cursor=cur-1')
      expect(urls[2]).toContain('cursor=cur-2')
    })

    it('#373: a never-synced local-only contract is enqueued as create, not update', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      // Save offline: the POST never reaches the server.
      ;(fetch as any).mockRejectedValue(new Error('offline'))
      await syncSaveContract(c('local'), true)

      // Server never saw it, so it is absent from the list response.
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => [] })
      const r = await refreshContracts()

      expect(r.contracts.map((x) => x.id)).toContain('local')
      expect(getSyncQueue().local?.op).toBe('create')

      // A manual retry must POST (create), not PUT (update).
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })
      await retryContractSync('local')
      expect((fetch as any).mock.calls.at(-1)[1].method).toBe('POST')
    })

    it('#374: a contract confirmed synced before is removed locally once missing from the server', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      ;(fetch as any).mockResolvedValue({
        ok: true,
        json: async () => [c('deleted-elsewhere')],
      })
      const first = await refreshContracts()
      expect(first.contracts.map((x) => x.id)).toContain('deleted-elsewhere')
      expect(getSyncStatuses()['deleted-elsewhere']?.state).toBe('synced')

      // The server no longer has it on the next refresh.
      ;(fetch as any).mockResolvedValue({ ok: true, json: async () => [] })
      const second = await refreshContracts()

      expect(second.contracts.map((x) => x.id)).not.toContain(
        'deleted-elsewhere'
      )
      expect(second.removedRemotely?.map((x) => x.id)).toContain(
        'deleted-elsewhere'
      )
    })

    it('refresh resumes from the saved cursor after an interrupted load', async () => {
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
      const page1 = { items: [c('p1')], next_cursor: 'cur-1' }
      ;(fetch as any)
        .mockResolvedValueOnce({ ok: true, json: async () => page1 })
        .mockRejectedValueOnce(new Error('timeout'))
      const first = await refreshContracts()
      expect(first.error).toBe('timeout')
      expect(getContracts().map((x) => x.id)).toContain('p1')

      ;(fetch as any).mockReset()
      ;(fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [c('p2')], next_cursor: null }),
      })
      const second = await refreshContracts()
      expect(second.error).toBeUndefined()
      const urls = (fetch as any).mock.calls.map((call: any[]) =>
        String(call[0])
      )
      expect(urls[0]).toContain('cursor=cur-1')
      expect(
        getContracts()
          .map((x) => x.id)
          .sort()
      ).toEqual(['p1', 'p2'])
    })
  })

  it('syncSaveContract catches DuplicateContractError and never throws', async () => {
    vi.spyOn(storage, 'saveContract').mockImplementationOnce(() => {
      throw new storage.DuplicateContractError(c('a').contract_id, 'testnet')
    })
    const result = await syncSaveContract(c('a'), true)
    expect(result.ok).toBe(false)
    expect(result.localSaved).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('syncSaveContract catches MaxRulesPerContractError and never throws', async () => {
    vi.spyOn(storage, 'saveContract').mockImplementationOnce(() => {
      throw new storage.MaxRulesPerContractError(50)
    })
    const result = await syncSaveContract(c('a'), true)
    expect(result.ok).toBe(false)
    expect(result.localSaved).toBe(false)
    expect(result.error).toBeTruthy()
  })
})
