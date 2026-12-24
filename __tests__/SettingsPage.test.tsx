import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SettingsPage from '@/app/settings/page';
import * as apiAuth from '@/lib/apiAuth';

jest.mock('@/lib/apiAuth', () => ({
  getApiKey: jest.fn(),
  saveApiKey: jest.fn(),
  clearApiKey: jest.fn(),
  isRemembered: jest.fn(),
  setRemembered: jest.fn(),
  testConnection: jest.fn(),
}));

const mockedApiAuth = apiAuth as jest.Mocked<typeof apiAuth>;

describe('SettingsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedApiAuth.getApiKey.mockReturnValue('');
    mockedApiAuth.isRemembered.mockReturnValue(false);
    mockedApiAuth.saveApiKey.mockResolvedValue(undefined);
    mockedApiAuth.clearApiKey.mockResolvedValue(undefined);
    mockedApiAuth.setRemembered.mockResolvedValue(undefined);
    mockedApiAuth.testConnection.mockResolvedValue({ ok: true, message: 'Connection successful' });
  });

  it('renders exactly one API key section', () => {
    render(<SettingsPage />);
    const sections = screen.getAllByTestId('api-key-section');
    expect(sections).toHaveLength(1);
  });

  it('saves the API key via the apiAuth helper', async () => {
    render(<SettingsPage />);
    const input = screen.getByLabelText(/api key/i);
    fireEvent.change(input, { target: { value: 'test-api-key' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(mockedApiAuth.saveApiKey).toHaveBeenCalledWith('test-api-key');
    });
  });

  it('clears the API key via the apiAuth helper', async () => {
    mockedApiAuth.getApiKey.mockReturnValue('test-api-key');
    render(<SettingsPage />);
    fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    await waitFor(() => {
      expect(mockedApiAuth.clearApiKey).toHaveBeenCalled();
    });
  });

  it('toggles the remember checkbox via setRemembered', async () => {
    render(<SettingsPage />);
    const checkbox = screen.getByRole('checkbox', { name: /remember/i });
    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(mockedApiAuth.setRemembered).toHaveBeenCalledWith(true);
    });
  });

  it('tests the connection and displays the result', async () => {
    render(<SettingsPage />);
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    await waitFor(() => {
      expect(mockedApiAuth.testConnection).toHaveBeenCalled();
    });
    expect(await screen.findByText(/connection successful/i)).toBeInTheDocument();
  });
});