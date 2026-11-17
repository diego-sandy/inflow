import { useEffect, useState } from 'react';
import { db } from '@/db/database';
import { useUIStore } from '@/store/ui-store';
import { connectBlocker, type ConnectTarget } from '@/lib/connection-requests';

export interface NewConnectionApi {
  /** Who the request would go to; null when the switch doesn't apply. */
  target: (ConnectTarget & { name: string; headline: string }) | null;
  /** Why a request can't be sent (already pending), or null. */
  blocked: string | null;
  /** The New connection switch is on for this draft. */
  on: boolean;
  setOn: (on: boolean) => void;
}

/**
 * The New connection switch in the composer. It applies only to a new-message
 * draft to one person you're not connected to: that is when the choice is
 * between an InMail and a connection request. Off by default; "New request"
 * and ⌘K (connectIntent) turn it on for the first draft that qualifies.
 */
export function useNewConnection(conversationId: string): NewConnectionApi {
  const isDraft = conversationId.startsWith('draft-');
  const [target, setTarget] = useState<NewConnectionApi['target']>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const on = useUIStore((s) => !!target && !blocked && !!s.newConnectionDrafts[conversationId]);

  useEffect(() => {
    let cancelled = false;
    setTarget(null);
    setBlocked(null);
    if (!isDraft || !db) return;
    (async () => {
      let found: NewConnectionApi['target'] = null;
      let why: string | null = null;
      try {
        const conv = await db.conversations.get(conversationId);
        const urns = conv?.participantUrns ?? [];
        if (urns.length === 1) {
          why = await connectBlocker(urns[0]);
          // Already connected: an ordinary message, no switch at all.
          if (!why || !why.startsWith('You are already connected')) {
            const profile = await db.profiles.get(urns[0]).catch(() => undefined);
            found = {
              profileUrn: urns[0],
              name: conv?.participantNames?.[0] || 'This person',
              headline: conv?.participantHeadlines?.[0] || profile?.occupation || '',
              pictureUrl: conv?.participantPictures?.[0] || '',
            };
          } else {
            why = null;
          }
        }
      } catch {
        found = null;
      }
      if (cancelled) return;
      setTarget(found);
      setBlocked(found ? why : null);
      // An intent from "New request" / ⌘K is spent on the first draft either way.
      const store = useUIStore.getState();
      if (store.connectIntent) {
        if (found && !why) store.setNewConnection(conversationId, true);
        store.clearConnectIntent();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId, isDraft]);

  return {
    target,
    blocked,
    on,
    setOn: (v) => useUIStore.getState().setNewConnection(conversationId, v),
  };
}
