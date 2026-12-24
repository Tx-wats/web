import { render, screen } from '@testing-library/react';
import RootLayout, { metadata } from '@/app/layout';

jest.mock('@/components/OfflineBanner', () => ({
  __esModule: true,
  default: () => <div data-testid="offline-banner" />,
}));

jest.mock('@/components/AlertSyncRunner', () => ({
  __esModule: true,
  default: () => <div data-testid="alert-sync-runner" />,
}));

describe('RootLayout', () => {
  it('exports metadata', () => {
    expect(metadata).toBeDefined();
    expect(typeof metadata.title).toBe('string');
  });

  it('renders children inside the html/body shell', () => {
    render(
      <RootLayout>
        <main data-testid="page-content">Hello</main>
      </RootLayout>,
    );

    expect(screen.getByTestId('page-content')).toBeInTheDocument();
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
    expect(screen.getByTestId('alert-sync-runner')).toBeInTheDocument();
  });
});
