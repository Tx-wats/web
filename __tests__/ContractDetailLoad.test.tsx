import { render, screen, waitFor } from '@testing-library/react'
import ContractDetailPage from '@/app/contracts/[id]/page'
import { getContract, getAlerts } from '@/lib/storage'
import { refreshContracts } from '@/lib/contractSync'
import type { WatchedContract } from '@/types'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}))

jest.mock('@/lib/storage', () => ({
  getContract: jest.fn(),
  getAlerts: jest.fn(() => []),
  getContracts: jest.fn(() => []),
  deleteAlertsByNetwork: jest.fn(),
}))

jest.mock('@/lib/contractSync', () => ({
  syncSaveContract: jest.fn(),
  syncDeleteContract: jest.fn(),
  isConflictError: jest.fn(() => false),
  refreshContracts: jest.fn(),
}))

jest.mock('@/lib/useAnalytics', () => ({
  useAnalytics: () => ({ trackEvent: jest.fn() }),
}))

jest.mock('@/hooks/useNow', () => ({
  useNow: () => Date.now(),
}))

jest.mock('@/components/ToastProvider', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

jest.mock('@/hooks/useAlertSync', () => ({
  useAlertSync: jest.fn(),
}))

jest.mock('@/lib/freighter', () => ({
  getWalletNetwork: jest.fn(),
  networkMismatchWarning: jest.fn(),
  readFreighterConnection: jest.fn().mockResolvedValue(null),
}))

const REMOTE_CONTRACT: WatchedContract = {
  id: 'remote-1',
  contract_id: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
  label: 'Remote Contract',
  network: 'testnet',
  webhook_url: 'https://example.com/hook',
  alert_rules: [],
  created_at: '2026-01-01T00:00:00.000Z',
  enabled: true,
}

describe('ContractDetailPage remote loading', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(getContract as jest.Mock).mockReturnValue(undefined)
    ;(getAlerts as jest.Mock).mockReturnValue([])
  })

  it('shows loading state and renders contract when found remotely', async () => {
    let resolveRefresh!: (val: { contracts: WatchedContract[]; error?: string }) => void
    ;(refreshContracts as jest.Mock).mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve
      })
    )

    render(<ContractDetailPage params={{ id: 'remote-1' }} />)

    expect(screen.getByText('Loading contract…')).toBeInTheDocument()
    expect(refreshContracts).toHaveBeenCalledTimes(1)

    resolveRefresh({ contracts: [REMOTE_CONTRACT] })

    await waitFor(() => {
      expect(screen.getByText('Remote Contract')).toBeInTheDocument()
    })
  })

  it('shows Contract Not Found when missing remotely', async () => {
    ;(refreshContracts as jest.Mock).mockResolvedValue({ contracts: [] })

    render(<ContractDetailPage params={{ id: 'missing-1' }} />)

    await waitFor(() => {
      expect(screen.getByText('Contract Not Found')).toBeInTheDocument()
    })
  })

  it('shows Unable to Reach Server when API is offline', async () => {
    ;(refreshContracts as jest.Mock).mockResolvedValue({
      contracts: [],
      error: 'Network error',
    })

    render(<ContractDetailPage params={{ id: 'offline-1' }} />)

    await waitFor(() => {
      expect(screen.getByText('Unable to Reach Server')).toBeInTheDocument()
    })
  })
})
