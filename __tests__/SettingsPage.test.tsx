import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SettingsPage from '@/app/settings/page';

jest.mock('@/lib/storage', () => ({
  exportAllStorageData: jest.fn(() => ({ ok: true })),
  clearTxWatchStorage: jest.fn(),
}));

import { exportAllStorageData, clearTxWatchStorage } from '@/lib/storage';

describe('SettingsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders the settings page', () => {
    render(<SettingsPage />);
    expect(screen.getByText(/settings/i)).toBeInTheDocument();
  });

  it('calls clearTxWatchStorage when resetting app data', async () => {
    render(<SettingsPage />);

    const resetButton = screen.getByRole('button', { name: /reset app data/i });
    fireEvent.click(resetButton);

    await waitFor(() => {
      expect(clearTxWatchStorage).toHaveBeenCalled();
    });
  });

  it('calls exportAllStorageData when exporting data', async () => {
    render(<SettingsPage />);

    const exportButton = screen.getByRole('button', { name: /export/i });
    fireEvent.click(exportButton);

    await waitFor(() => {
      expect(exportAllStorageData).toHaveBeenCalled();
    });
  });
});
