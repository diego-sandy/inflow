import { useCallback, useEffect, useState } from 'react';
import { sendBridgeMessage } from '@/lib/bridge';
import { useUIStore } from '@/store/ui-store';
import type { SentInvitation } from '@/types/network';

interface SentState {
  invitations: SentInvitation[];
  /** False when LinkedIn stopped answering part-way (throttled). */
  complete: boolean;
  loaded: boolean;
}

// Kept for the session: the list is fetched on demand (it is not stored in the
// database), and flipping between Received and Sent shouldn't refetch it.
let cache: SentState = { invitations: [], complete: true, loaded: false };
const listeners = new Set<(s: SentState) => void>();

function publish(next: SentState) {
  cache = next;
  for (const l of listeners) l(cache);
}

/** For tests. */
export function resetSentInvitationsCache() {
  cache = { invitations: [], complete: true, loaded: false };
}

/** The pending sent requests as last fetched (empty until the Sent list has loaded). */
export function sentInvitationsSnapshot(): SentInvitation[] {
  return cache.invitations;
}

/**
 * A request just sent from inflow: on top of the list at once, as LinkedIn
 * will list it, without fetching the whole list again.
 */
export function addSentInvitation(inv: SentInvitation) {
  const rest = cache.invitations.filter((i) => i.id !== inv.id && i.toUrn !== inv.toUrn);
  publish({ ...cache, invitations: [inv, ...rest] });
  // Only a count we know: before the list has loaded, one new request isn't it.
  if (cache.loaded) useUIStore.getState().setSentInvitationsCount(cache.invitations.length);
}

/**
 * The user's pending sent connection requests, read-only. Fetched the first
 * time it's needed (`active`), then on refresh.
 */
export function useSentInvitations(active: boolean) {
  const [state, setState] = useState<SentState>(cache);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await sendBridgeMessage({ type: 'FETCH_SENT_INVITATIONS' });
      if (res.success && res.data) {
        const list = [...(res.data.invitations as SentInvitation[])].sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0));
        publish({ invitations: list, complete: res.data.complete !== false, loaded: true });
        // The side panel shows the count once there is one.
        useUIStore.getState().setSentInvitationsCount(list.length);
      } else {
        setError(res.error || 'Failed to load sent invitations');
      }
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    listeners.add(setState);
    setState(cache);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  useEffect(() => {
    if (active && !cache.loaded) void refresh();
  }, [active, refresh]);

  return { ...state, syncing, error, refresh };
}
