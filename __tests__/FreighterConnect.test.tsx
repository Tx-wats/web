import { vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
} from '@stellar/freighter-api'
import FreighterConnect from '@/components/FreighterConnect'
import { broadcastWalletChangeIfChanged } from '@/lib/walletEvents'
import { createFreighterApiMock } from './mocks/freighterApi'

vi.mock('@stellar/freighter-api', () => createFreighterApiMock())

const mockIsConnected = vi.mocked(isConnected)
const mockGetAddress = vi.mocked(getAddress)
const mockGetNetworkDetails = vi.mocked(getNetworkDetails)
const mockRequestAccess = vi.mocked(requestAccess)

const MOCK_PUBLIC_KEY =
  'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const WALLET_STORAGE_KEY = 'freighter_public_key'

/** Shape of the `error` field the package returns instead of throwing. */
const EXTENSION_MISSING = { code: -1, message: 'Extension not detected' }

/** Extension installed and approved for this site. */
function mockConnectedSession(publicKey = MOCK_PUBLIC_KEY) {
  mockIsConnected.mockResolvedValue({ isConnected: true })
  mockGetAddress.mockResolvedValue({ address: publicKey })
  mockGetNetworkDetails.mockResolvedValue({
    network: 'TESTNET',
    networkUrl: 'https://horizon-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  })
  mockRequestAccess.mockResolvedValue({ address: publicKey })
}

/** Extension installed, but the user has not connected this site yet. */
function mockDisconnectedSession() {
  mockIsConnected.mockResolvedValue({ isConnected: false })
  mockGetAddress.mockResolvedValue({ address: '' })
  mockGetNetworkDetails.mockResolvedValue({
    network: 'TESTNET',
    networkUrl: 'https://horizon-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  })
  mockRequestAccess.mockResolvedValue({ address: MOCK_PUBLIC_KEY })
}

/** No extension: the API reports an error instead of a connection state. */
function mockExtensionMissing() {
  mockIsConnected.mockResolvedValue({
    isConnected: false,
    error: EXTENSION_MISSING,
  })
  mockGetAddress.mockResolvedValue({ address: '', error: EXTENSION_MISSING })
  mockGetNetworkDetails.mockResolvedValue({
    network: '',
    networkUrl: '',
    networkPassphrase: '',
    error: EXTENSION_MISSING,
  })
  mockRequestAccess.mockResolvedValue({ address: '', error: EXTENSION_MISSING })
}

describe('FreighterConnect', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    mockDisconnectedSession()
  })

  describe('connection states', () => {
    it('shares one extension probe across all wallet reads on mount', async () => {
      mockConnectedSession()
      // The current connected state is already known; initial probes should
      // not announce it again and trigger another network sync.
      broadcastWalletChangeIfChanged(MOCK_PUBLIC_KEY)

      render(
        <>
          <FreighterConnect />
          <FreighterConnect />
        </>
      )

      await waitFor(() => {
        expect(screen.getAllByText(/GAAA\.\.\.AAAA/)).toHaveLength(2)
      })

      expect(mockIsConnected).toHaveBeenCalledTimes(1)
      expect(mockGetAddress).toHaveBeenCalledTimes(1)
      expect(mockGetNetworkDetails).toHaveBeenCalledTimes(1)
    })

    it('renders connect button when not connected', async () => {
      render(<FreighterConnect />)
      expect(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      ).toBeInTheDocument()
    })

    it('renders connected state with public key', async () => {
      mockConnectedSession()

      render(<FreighterConnect />)

      await waitFor(() => {
        expect(screen.getByText(/GAAA\.\.\.AAAA/)).toBeInTheDocument()
      })
    })

    it('shows disconnect button when connected', async () => {
      mockConnectedSession()

      render(<FreighterConnect />)

      await waitFor(() => {
        expect(screen.getByText('Disconnect')).toBeInTheDocument()
      })
    })

    it('disconnects when disconnect button is clicked', async () => {
      mockConnectedSession()

      render(<FreighterConnect />)

      await waitFor(() => {
        expect(screen.getByText('Disconnect')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByText('Disconnect'))

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /Connect Freighter/ })
        ).toBeInTheDocument()
      })
    })
  })

  describe('rejection handling', () => {
    it('shows error when user rejects connection', async () => {
      mockRequestAccess.mockRejectedValue(new Error('User rejected'))

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getByText('User rejected')).toBeInTheDocument()
      })
    })

    it('shows the API error message when the wallet returns one', async () => {
      mockRequestAccess.mockResolvedValue({
        address: '',
        error: { code: -1, message: 'User declined access' },
      })

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getByText('User declined access')).toBeInTheDocument()
      })
    })

    it('clears error when user tries again', async () => {
      mockRequestAccess
        .mockRejectedValueOnce(new Error('User rejected'))
        .mockResolvedValueOnce({ address: MOCK_PUBLIC_KEY })

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getByText('User rejected')).toBeInTheDocument()
      })

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.queryByText('User rejected')).not.toBeInTheDocument()
      })
    })
  })

  describe('unavailable extension', () => {
    it('shows error and install link when extension is not installed', async () => {
      mockExtensionMissing()

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getAllByText(/Freighter not installed/).length).toBeGreaterThan(0)
        expect(
          screen.getByText(
            'Freighter not installed — install the extension and reload'
          )
        ).toBeInTheDocument()
        expect(
          screen.getByRole('link', { name: /Install Freighter/i })
        ).toHaveAttribute('href', 'https://www.freighter.app/')
        expect(
          screen.getByRole('button', { name: /check again/i })
        ).toBeInTheDocument()
      })
    })

    it('does not auto-open the install page after a failed connect', async () => {
      mockExtensionMissing()
      const windowOpenSpy = vi
        .spyOn(window, 'open')
        .mockImplementation(() => null)

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getByText(/Freighter not installed/)).toBeInTheDocument()
      })

      expect(windowOpenSpy).not.toHaveBeenCalled()

      windowOpenSpy.mockRestore()
    })

    it('opens the install page with noopener,noreferrer when the link is clicked', async () => {
      mockExtensionMissing()
      const windowOpenSpy = vi
        .spyOn(window, 'open')
        .mockImplementation(() => null)

      render(<FreighterConnect />)

      fireEvent.click(
        await screen.findByRole('button', { name: /Connect Freighter/ })
      )

      await waitFor(() => {
        expect(screen.getByText(/Freighter not installed/)).toBeInTheDocument()
      })

      fireEvent.click(screen.getByRole('link', { name: /Install Freighter/i }))

      expect(windowOpenSpy).toHaveBeenCalledWith(
        'https://www.freighter.app/',
        '_blank',
        'noopener,noreferrer'
      )

      windowOpenSpy.mockRestore()
    })
  })
})
