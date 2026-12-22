import { vi } from 'vitest'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))

import { apiFetch } from '@/lib/api'
import {
  ConflictError,
  createContract,
  listContracts,
  updateContract,
} from '@/lib/contractsApi'
import { refreshContracts } from '@/lib/contractSync'
import { getContracts, replaceContracts } from '@/lib/storage'

const CID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'

// Sample GET /contracts payload as tx-watch-core returns it.
const coreContracts = [
  {
    id: 'c1',
    label: 'Treasury',
    contract_id: CID,
    network: 'mainnet',
    rules: [
      { type: 'LargeTransfer', threshold_xlm: 1000 },
      { type: 'AdminFunctionCalled', function_names: ['set_admin', 'upgrade'] },
    ],
    webhook_url: 'https://hooks.example.com/txwatch',
    enabled: true,
    created_at: 1700000000000,
    updated_at: 1700000001000,
  },
  {
    id: 'c2',
    label: 'Pool',
    contract_id: CID,
    network: 'testnet',
    rules: [{ type: 'FunctionCalled', function_name: 'swap' }],
    webhook_url: 'https://hooks.example.com/pool',
    created_at: 1700000000000,
    updated_at: 1700000000000,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})
afterEach(() => vi.unstubAllEnvs())

describe('listContracts', () => {
  it('accepts core payloads', async () => {
    vi.mocked(apiFetch).mockResolvedValue(coreContracts)
    expect(await listContracts()).toEqual(coreContracts)
  })

  it('rejects the whole list when one entry has a renamed field', async () => {
    const { webhook_url, ...rest } = coreContracts[1]
    vi.mocked(apiFetch).mockResolvedValue([
      coreContracts[0],
      { ...rest, webhookUrl: webhook_url },
    ])
    await expect(listContracts()).rejects.toThrow(
      'Invalid contracts response: entry 1: invalid webhook_url'
    )
  })

  it('rejects non-array bodies', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ contracts: coreContracts })
    await expect(listContracts()).rejects.toThrow(/expected an array/)
  })

  it('follows cursors across several pages', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ items: [coreContracts[0]], next_cursor: 'page-2' })
      .mockResolvedValueOnce({ items: [coreContracts[1]], next_cursor: null })

    expect(await listContracts()).toEqual(coreContracts)
    expect(apiFetch).toHaveBeenCalledTimes(2)
    expect(vi.mocked(apiFetch).mock.calls[0][0]).toContain('/contracts')
    expect(vi.mocked(apiFetch).mock.calls[0][0]).not.toContain('cursor=')
    expect(vi.mocked(apiFetch).mock.calls[1][0]).toContain('cursor=page-2')
  })

  it('stops when the server returns no next cursor', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      items: [coreContracts[0]],
      next_cursor: null,
    })

    expect(await listContracts()).toEqual([coreContracts[0]])
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('surfaces an error when a later page fails', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ items: [coreContracts[0]], next_cursor: 'page-2' })
      .mockRejectedValueOnce(new Error('Request timed out'))

    await expect(listContracts()).rejects.toThrow('Request timed out')
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})

describe('refreshContracts with an invalid response', () => {
  it('keeps the local cache and surfaces the error', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    replaceContracts([coreContracts[0] as never])
    vi.mocked(apiFetch).mockResolvedValue([
      { ...coreContracts[1], rules: [{ type: 'Bogus' }] },
    ])
    const r = await refreshContracts()
    expect(r.error).toMatch(/Invalid contracts response: entry 0/)
    expect(getContracts().map((c) => c.id)).toEqual(['c1'])
  })

  it('keeps the pages already fetched when pagination is interrupted', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api')
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ items: [coreContracts[0]], next_cursor: 'page-2' })
      .mockRejectedValueOnce(new Error('Request timed out'))

    const r = await refreshContracts()
    expect(r.error).toMatch(/Request timed out/)
    expect(getContracts().map((c) => c.id)).toEqual(['c1'])
  })
})

describe('updateContract version preconditions', () => {
  const local = coreContracts[0]

  it('sends the base version as If-Match', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...local, label: 'Renamed' })
    await updateContract(local.id, { ...local, label: 'Renamed' }, local.updated_at)
    const [path, init] = vi.mocked(apiFetch).mock.calls[0]
    expect(path).toBe(`/contracts/${local.id}`)
    expect(init?.method).toBe('PUT')
    const headers = init?.headers as Record<string, string>
    expect(headers['If-Match']).toBe(`"${local.updated_at}"`)
    expect(JSON.parse(init?.body as string).updated_at).toBe(local.updated_at)
  })

  it('parses a 409 into a ConflictError carrying the server copy', async () => {
    const server = { ...local, label: 'Server', updated_at: 1700000009000 }
    vi.mocked(apiFetch).mockRejectedValue(
      Object.assign(new Error('conflict'), { status: 409, body: { contract: server } })
    )
    const err = await updateContract(local.id, local, local.updated_at).catch((e) => e)
    expect(err).toBeInstanceOf(ConflictError)
    expect(err.serverContract).toEqual(server)
  })

  it('parses a 412 into a ConflictError carrying the server copy', async () => {
    const server = { ...local, label: 'Server', updated_at: 1700000009000 }
    vi.mocked(apiFetch).mockRejectedValue(
      Object.assign(new Error('precondition failed'), { status: 412, body: server })
    )
    const err = await updateContract(local.id, local, local.updated_at).catch((e) => e)
    expect(err).toBeInstanceOf(ConflictError)
    expect(err.serverContract).toEqual(server)
  })
})

describe('createContract idempotency', () => {
  const draft = { ...coreContracts[0], id: undefined }

  it('sends a stable Idempotency-Key across retries', async () => {
    vi.mocked(apiFetch)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(coreContracts[0])
    await createContract(draft as never, 'key-123').catch(() => undefined)
    await createContract(draft as never, 'key-123')
    const keys = vi
      .mocked(apiFetch)
      .mock.calls.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key'])
    expect(keys).toEqual(['key-123', 'key-123'])
  })

  it('treats same-ID already exists as success and returns the server copy', async () => {
    const server = { ...coreContracts[0], label: 'Stored', updated_at: 1700000005000 }
    vi.mocked(apiFetch).mockRejectedValue(
      Object.assign(new Error('already exists'), {
        status: 409,
        body: { error: 'already exists', id: server.id, contract: server },
      })
    )
    await expect(createContract(draft as never, 'key-123')).resolves.toEqual(server)
  })
})
