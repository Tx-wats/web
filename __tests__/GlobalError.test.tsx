import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the shared backup helper module used by both global-error and error pages.
const downloadTxWatchBackupMock = vi.fn();
vi.mock('@/lib/txWatchBackup', () => ({
  downloadTxWatchBackup: (...args: unknown[]) => downloadTxWatchBackupMock(...args),
}));

// Mock storage module: clearTxWatchStorage and getLastStorageError.
const clearTxWatchStorageMock = vi.fn();
const getLastStorageErrorMock = vi.fn();
vi.mock('@/lib/storage', () => ({
  clearTxWatchStorage: (...args: unknown[]) => clearTxWatchStorageMock(...args),
  getLastStorageError: (...args: unknown[]) => getLastStorageErrorMock(...args),
}));

// Mock storageLogger so the page does not depend on missing exports.
vi.mock('@/lib/storageLogger', () => ({
  logStorageError: vi.fn(),
}));

import GlobalError from '@/app/global-error';

describe('GlobalError', () => {
  const originalConsoleError = console.error;

  beforeEach(() => {
    vi.clearAllMocks();
    getLastStorageErrorMock.mockReturnValue('txwatch:corrupted-key');
    clearTxWatchStorageMock.mockResolvedValue(undefined);
    downloadTxWatchBackupMock.mockResolvedValue(undefined);
    // Silence React's expected error boundary logging during tests.
    console.error = vi.fn();
  });

  afterEach(() => {
    console.error = originalConsoleError;
  });

  it('renders the error message and recovery actions', () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('boom')} reset={reset} />);

    expect(screen.getByText(/boom/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /download backup/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reset/i })).toBeInTheDocument();
  });

  it('calls the shared backup helper when downloading a backup', async () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('boom')} reset={reset} />);

    fireEvent.click(screen.getByRole('button', { name: /download backup/i }));

    await waitFor(() => {
      expect(downloadTxWatchBackupMock).toHaveBeenCalledTimes(1);
    });
  });

  it('clears storage and invokes the reset callback on reset', async () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('boom')} reset={reset} />);

    fireEvent.click(screen.getByRole('button', { name: /reset/i }));

    await waitFor(() => {
      expect(clearTxWatchStorageMock).toHaveBeenCalledTimes(1);
      expect(reset).toHaveBeenCalledTimes(1);
    });
  });

  it('uses getLastStorageError for the corrupted storage key', () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('boom')} reset={reset} />);

    expect(getLastStorageErrorMock).toHaveBeenCalled();
    expect(screen.getByText(/txwatch:corrupted-key/i)).toBeInTheDocument();
  });
});