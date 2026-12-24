import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom'

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('filter=with_alerts'),
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => '/contracts',
}))

jest.mock('../lib/storage', () => ({
  getContracts: jest.fn(() => [
    {
      id: 'c1',
      name: 'Alpha Contract',
      address: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      network: 'testnet',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      rules: [],
      alerts: [],
    },
  ]),
  saveContracts: jest.fn(),
  subscribeToStorageChanges: jest.fn(() => () => {}),
}))

import ContractsClient from '../app/contracts/ContractsClient'

describe('ContractsClient contractFilter reset and chip rendering', () => {
  it('renders the contractFilter chip once and shows Reset filters when it causes an empty list', () => {
    render(<ContractsClient />)

    expect(screen.getAllByRole('button', { name: /remove filter/i })).toHaveLength(1)
    expect(screen.getByText('No matching contracts')).toBeInTheDocument()

    const resetButton = screen.getByRole('button', { name: /reset filters/i })
    expect(resetButton).toBeInTheDocument()

    fireEvent.click(resetButton)

    expect(screen.queryByRole('button', { name: /remove filter/i })).not.toBeInTheDocument()
    expect(screen.getByText('Alpha Contract')).toBeInTheDocument()
  })
})
