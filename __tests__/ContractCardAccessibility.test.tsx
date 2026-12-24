import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom'
import ContractCard from '../components/ContractCard'
import { WatchedContract } from '@/types'
import {
  markAlertsRead,
  getLastSeenAt,
  getUnreadCount,
  resetReadState,
  READ_STATE_STORAGE_KEY,
} from '@/lib/alertReadState'

const mockContract: WatchedContract = {
  id: 'test-contract-1',
  label: 'Test Escrow Contract',
  contract_id: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA7',
  network: 'testnet',
  rules: [
    { type: 'AnyTransaction' },
  ],
  webhook_url: 'https://example.com/webhook',
  created_at: 1700000000000,
  updated_at: 1700000000000,
  enabled: true,
}

describe('ContractCard Accessibility in Selection Mode (Issue #217)', () => {
  it('renders a label element instead of a div role="button" when selectable', () => {
    const onToggleSelect = jest.fn()
    const { container } = render(
      <ContractCard
        contract={mockContract}
        selectable={true}
        selected={false}
        onToggleSelect={onToggleSelect}
      />
    )

    // Ensure there is no div with role="button" nesting the checkbox
    expect(screen.queryByRole('button', { name: /select/i })).not.toBeInTheDocument()
    expect(container.querySelector('[role="button"]')).toBeNull()

    // The root element must be a <label>
    const label = container.querySelector('label')
    expect(label).toBeInTheDocument()
    expect(label).toHaveAttribute('id', 'contract-test-contract-1')

    // The checkbox must be present and accessible
    const checkbox = screen.getByRole('checkbox', {
      name: `Select ${mockContract.label}`,
    })
    expect(checkbox).toBeInTheDocument()
    expect(checkbox).not.toBeChecked()

    // Clicking the checkbox calls onToggleSelect
    fireEvent.click(checkbox)
    expect(onToggleSelect).toHaveBeenCalledWith(mockContract.id)
  })

  it('toggles selection when clicking the label', () => {
    const onToggleSelect = jest.fn()
    const { container } = render(
      <ContractCard
        contract={mockContract}
        selectionMode={true}
        selected={false}
        onToggleSelected={onToggleSelect}
      />
    )

    const checkbox = screen.getByRole('checkbox', {
      name: `Select ${mockContract.label}`,
    })
    expect(checkbox).not.toBeChecked()

    // Trigger change via checkbox (label clicks forward to input)
    fireEvent.change(checkbox, { target: { checked: true } })
    expect(onToggleSelect).toHaveBeenCalledWith(mockContract.id)
  })

  it('renders a link when not in selection mode', () => {
    const { container } = render(
      <ContractCard
        contract={mockContract}
        selectable={false}
      />
    )

    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', `/contracts/${mockContract.id}`)
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
  })
})

describe('alertReadState module', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('stores a single last_seen_at per contract and network when marking alerts read', () => {
    const before = Date.now()
    markAlertsRead(mockContract.id, mockContract.network)

    const stored = window.localStorage.getItem(READ_STATE_STORAGE_KEY)
    expect(stored).not.toBeNull()

    const parsed = JSON.parse(stored as string)
    const entry = parsed[mockContract.id]?.[mockContract.network]
    expect(typeof entry).toBe('number')
    expect(entry).toBeGreaterThanOrEqual(before)

    // No growing list of IDs is persisted
    expect(Array.isArray(entry)).toBe(false)
    expect(getLastSeenAt(mockContract.id, mockContract.network)).toBe(entry)
  })

  it('clears the unread count after marking alerts as read', () => {
    const alertTimestamps = [Date.now() - 5000, Date.now() - 1000]
    expect(getUnreadCount(mockContract.id, mockContract.network, alertTimestamps)).toBe(2)

    markAlertsRead(mockContract.id, mockContract.network)

    expect(getUnreadCount(mockContract.id, mockContract.network, alertTimestamps)).toBe(0)
  })

  it('removes the stored key on reset', () => {
    markAlertsRead(mockContract.id, mockContract.network)
    expect(window.localStorage.getItem(READ_STATE_STORAGE_KEY)).not.toBeNull()

    resetReadState()

    expect(window.localStorage.getItem(READ_STATE_STORAGE_KEY)).toBeNull()
    expect(getLastSeenAt(mockContract.id, mockContract.network)).toBeNull()
  })
})
