import { useState, useCallback, useEffect, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/database';
import { useBackgroundMessage } from '@/hooks/useBackgroundMessage';
import { sendBridgeMessage } from '@/lib/bridge';
import { useUIStore } from '@/store/ui-store';

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}
function getOnline() { return navigator.onLine; }

interface SyncState {
  state: 'idle' | 'syncing' | 'error';
  message?: string;
}

interface SyncProgress {
  categories: Record<string, { phase: string; totalDiscovered: number }>;
  queue: { pending: number; syncing: number; done: number; failed: number; total: number };
}

interface SyncStatusIndicatorProps {
  accountName?: string;
}

export function SyncStatusIndicator({ accountName }: SyncStatusIndicatorProps) {
  const online = useSyncExternalStore(subscribeOnline, getOnline);
  const [sync, setSync] = useState<SyncState>({ state: 'idle' });
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [sseConnected, setSseConnected] = useState(true);

  // Count queued actions for offline indicator
  const queuedCount = useLiveQuery(
    () => db ? db.pendingActions.where('status').equals('queued').count() : 0,
    [],
    0
  );

  useBackgroundMessage(
    useCallback((msg: any) => {
      if (msg.type === 'SYNC_STATUS') {
        setSync({ state: msg.state, message: msg.message });
      }
      if (msg.type === 'SYNC_PROGRESS') {
        setProgress(msg.progress);
      }
      if (msg.type === 'SSE_STATUS') {
        setSseConnected(msg.connected);
      }
    }, [])
  );

  // Fetch initial sync progress and SSE status on mount
  useEffect(() => {
    sendBridgeMessage({ type: 'GET_SYNC_PROGRESS' }).then((res) => {
      if (res.success && res.data) {
        setProgress(res.data);
      }
    }).catch(() => {});
    sendBridgeMessage({ type: 'GET_SSE_STATUS' }).then((res) => {
      if (res.success && res.data) {
        setSseConnected(res.data.connected);
      }
    }).catch(() => {});
  }, []);

  const isSyncing = sync.state === 'syncing';

  // Check if discovery or backfill is in progress
  const isDiscovering = progress && Object.values(progress.categories).some(
    (c) => c.phase === 'discovering'
  );
  const isBackfilling = progress && progress.queue.pending > 0;

  const active = isSyncing || isDiscovering || isBackfilling;

  // Build status text
  let statusText = '';
  if (!online) {
    statusText = queuedCount > 0 ? `Offline (${queuedCount} queued)` : 'Offline';
  } else if (!sseConnected) {
    statusText = 'Reconnecting...';
  } else if (sync.state === 'error') {
    // It said "Up to date" in red, which read as fine.
    statusText = 'Sync failed';
  } else if (active) {
    statusText = 'Syncing';
  } else {
    statusText = 'Up to date';
  }

  const upToDate = statusText === 'Up to date';

  const icon = upToDate ? (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ) : (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={active ? 'animate-reverse-spin' : ''}
    >
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );

  const signedIn = accountName ? `Signed in as ${accountName}` : undefined;
  const failed = online && sseConnected && sync.state === 'error';

  // Just a status line. The logs live in Settings › About; the one shortcut
  // left here is a failed sync, which is exactly when you'd want them.
  if (failed) {
    return (
      <button
        onClick={() => useUIStore.getState().openLogs()}
        title={signedIn ? `${signedIn} · Sync failed. Click to see the logs.` : 'Sync failed. Click to see the logs.'}
        className="flex cursor-pointer items-center gap-1.5 text-xs text-red-600 outline-none hover:underline dark:text-red-400"
      >
        {icon}
        <span>{statusText}</span>
      </button>
    );
  }
  return (
    <span
      data-testid="sync-status"
      title={signedIn}
      className={`flex items-center gap-1.5 text-xs ${
        !online ? 'text-fg-faint'
        : !sseConnected ? 'text-yellow-600 dark:text-yellow-500'
        : 'text-fg-faint'
      }`}
    >
      {icon}
      <span>{statusText}</span>
    </span>
  );
}
