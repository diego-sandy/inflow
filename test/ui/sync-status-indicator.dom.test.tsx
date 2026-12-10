// @vitest-environment jsdom
// The sync indicator shows a static "✓ Up to date" once syncing finishes,
// rather than a "Synced Xs ago" label that counts up.
import '../dom-setup';

const { sendBridgeMessage } = vi.hoisted(() => ({ sendBridgeMessage: vi.fn() }));
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage }));

let backgroundHandler: ((msg: any) => void) | null = null;
vi.mock('@/hooks/useBackgroundMessage', () => ({
  useBackgroundMessage: (handler: (msg: any) => void) => {
    backgroundHandler = handler;
  },
}));

vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => 0 }));

import { render, screen, act, fireEvent } from '@testing-library/react';
import { useUIStore } from '@/store/ui-store';
import { SyncStatusIndicator } from '@/components/common/SyncStatusIndicator';

const CHECK_PATH = 'M20 6 9 17l-5-5';

beforeEach(() => {
  backgroundHandler = null;
  sendBridgeMessage.mockReset();
  sendBridgeMessage.mockResolvedValue({ success: true, data: null });
});

it('shows "Up to date" with a check icon when idle', () => {
  const { container } = render(<SyncStatusIndicator />);
  expect(screen.getByText('Up to date')).toBeInTheDocument();
  expect(container.querySelector(`svg path[d="${CHECK_PATH}"]`)).not.toBeNull();
});

it('shows "Syncing" while a sync is in progress', () => {
  const { container } = render(<SyncStatusIndicator />);
  act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'syncing' }));
  expect(screen.getByText('Syncing')).toBeInTheDocument();
  expect(container.querySelector(`svg path[d="${CHECK_PATH}"]`)).toBeNull();
});

it('returns to "Up to date" after sync completes — no "Synced Xs ago" counter', () => {
  const { container } = render(<SyncStatusIndicator />);
  act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'syncing' }));
  act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'idle' }));
  expect(screen.getByText('Up to date')).toBeInTheDocument();
  expect(screen.queryByText(/Synced/)).toBeNull();
  expect(container.querySelector(`svg path[d="${CHECK_PATH}"]`)).not.toBeNull();
});

// The logs moved to Settings › About. The status line is just a status line,
// except after a failed sync, when it says so and opens the logs.
describe('opening the logs', () => {
  beforeEach(() => act(() => useUIStore.setState({ logsOpen: false })));

  it('is not a button while things are fine', () => {
    render(<SyncStatusIndicator accountName="Dana Whitfield" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('sync-status').title).toBe('Signed in as Dana Whitfield');
  });

  it('says "Sync failed" after an error, and a click opens the logs', () => {
    render(<SyncStatusIndicator accountName="Dana Whitfield" />);
    act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'error', message: 'boom' }));
    const btn = screen.getByRole('button', { name: /Sync failed/ });
    expect(btn.title).toMatch(/Click to see the logs/);
    expect(screen.queryByText('Up to date')).toBeNull();
    fireEvent.click(btn);
    expect(useUIStore.getState().logsOpen).toBe(true);
  });

  it('goes back to a plain line once a sync succeeds', () => {
    render(<SyncStatusIndicator />);
    act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'error' }));
    act(() => backgroundHandler!({ type: 'SYNC_STATUS', state: 'idle' }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
  });
});
