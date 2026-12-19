import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import StorageBootstrap from '@/components/StorageBootstrap'
import { CONTRACTS_KEY, STORAGE_VERSION_KEY } from '@/lib/storageKeys'

// #509: migrateStorage is wired in through runMigrations(), which the root
// layout triggers by mounting <StorageBootstrap />. These tests pin that call
// site so the migration runner cannot silently become dead code again.
describe('StorageBootstrap', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('stamps the storage version on mount', () => {
    expect(localStorage.getItem(STORAGE_VERSION_KEY)).toBeNull()
    render(<StorageBootstrap />)
    expect(Number(localStorage.getItem(STORAGE_VERSION_KEY))).toBeGreaterThan(0)
  })

  it('upgrades unversioned contracts on mount', () => {
    localStorage.setItem(
      CONTRACTS_KEY,
      JSON.stringify([
        {
          id: 'c1',
          label: 'Legacy',
          contract_id: 'CABC',
          network: 'testnet',
          rules: [],
          webhook_url: 'https://example.com/hook',
          created_at: 1,
          updated_at: 1,
        },
      ])
    )
    render(<StorageBootstrap />)
    const [contract] = JSON.parse(localStorage.getItem(CONTRACTS_KEY) ?? '[]')
    expect(contract.enabled).toBe(true)
  })

  // #597: corrupt storage is quarantined instead of overwritten, and the user
  // is offered a download of the raw value that failed to parse.
  it('shows a corrupt-data banner with a download action after a storage error', async () => {
    const raw = '{not valid json'
    localStorage.setItem(CONTRACTS_KEY, raw)

    render(<StorageBootstrap />)

    const banner = await screen.findByRole('alert')
    expect(banner).toBeTruthy()

    const download = screen.getByRole('button', { name: /download/i })
    expect(download).toBeTruthy()

    const createObjectURL = vi.fn(() => 'blob:corrupt-data')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
    })

    fireEvent.click(download)

    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1)
    })

    const blob = createObjectURL.mock.calls[0][0] as Blob
    expect(await blob.text()).toBe(raw)
  })

  it('quarantines the raw value under a timestamped key before overwriting', async () => {
    const raw = '{not valid json'
    localStorage.setItem(CONTRACTS_KEY, raw)

    render(<StorageBootstrap />)

    await screen.findByRole('alert')

    const quarantinedKeys = Object.keys(localStorage).filter((key) =>
      key.startsWith('txwatch_corrupt_')
    )
    expect(quarantinedKeys.length).toBeGreaterThan(0)
    expect(localStorage.getItem(quarantinedKeys[0])).toBe(raw)
  })
})