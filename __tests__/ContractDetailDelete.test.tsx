import { vi, describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import ContractDetailPage from '@/app/contracts/[id]/page'
import type { WatchedContract } from '@/types'

const mockPush = vi.fn()
const mockShowToast = vi.fn()
const mockTrackEvent = vi.fn()
const mockSyncDeleteContract = vi.fn()

const contract: WatchedContract = {
  id: 'c-delete-test',
  label: 'Delete Test Contract',
  contract_id: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
  network: 'testnet',
  rules: [{ type: 'AnyTransaction' }],
  webhook_url: 'https://example.com/webhook',
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
} as WatchedContract

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, back: vi.fn() }),
}))

vi.mock('@/lib/storage', () => ({
  getContract: () => contract,
  getContracts: () => [contract],
  getAlerts: () => [],
  deleteAlertsByNetwork: vi.fn(),
  saveContract: vi.fn().mockReturnValue(true),
  deleteContract: vi.fn(),
}))

vi.mock('@/lib/contractSync', () => ({
  syncSaveContract: vi.fn().mockResolvedValue({ ok: true, localSaved: true }),
  syncDeleteContract: (...args: unknown[]) => mockSyncDeleteContract(...args),
  isConflictError: () => false,
}))

vi.mock('@/lib/useAnalytics', () => ({
  useAnalytics: () => ({ trackEvent: mockTrackEvent }),
}))

vi.mock('@/components/ToastProvider', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))

vi.mock('@/hooks/useAlertSync', () => ({
  useAlertSync: () => ({
    live: false,
    lastSync: null,
    enabled: false,
    syncNow: vi.fn(),
  }),
}))

vi.mock('@/components/WebhookLog', () => ({ default: () => null }))
vi.mock('@/components/WebhookTestButton', () => ({ default: () => null }))

function openDeleteModal() {
  render(<ContractDetailPage params={{ id: contract.id }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  return screen.getByRole('dialog')
}

describe('ContractDetailPage handleDelete', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('awaits syncDeleteContract with busy state, then tracks event, navigates, and shows success toast', async () => {
    let resolveDelete!: (val: { ok: boolean }) => void
    mockSyncDeleteContract.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve
        })
    )

    const dialog = openDeleteModal()
    const confirmBtn = within(dialog).getByRole('button', { name: 'Delete' })
    fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Deleting…' })).toBeDisabled()
    })
    expect(mockTrackEvent).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()

    resolveDelete({ ok: true })

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/contracts')
    })
    expect(mockTrackEvent).toHaveBeenCalledWith('contract_deleted', {
      contractId: contract.id,
    })
    expect(mockShowToast).toHaveBeenCalledWith('Contract deleted', 'success')
  })

  it('shows error toast and does not navigate or track event when syncDeleteContract returns ok: false', async () => {
    mockSyncDeleteContract.mockResolvedValue({ ok: false })

    const dialog = openDeleteModal()
    const confirmBtn = within(dialog).getByRole('button', { name: 'Delete' })
    fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith(
        'Could not delete contract on the server',
        'error'
      )
    })
    expect(mockPush).not.toHaveBeenCalled()
    expect(mockTrackEvent).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('button', { name: 'Delete' })).not.toBeDisabled()
  })
})
