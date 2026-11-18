import { useEffect, useState } from 'react';
import { db } from '@/db/database';
import { useUIStore } from '@/store/ui-store';
import { useSentInvitations } from '@/hooks/useSentInvitations';
import type { ConnectTarget } from '@/lib/connection-requests';

export const PENDING_REASON = 'A request to them is already pending.';

export interface NewConnectionApi {
  /** Who the request would go to; null when the choice doesn't apply. */
  target: (ConnectTarget & { name: string; headline: string }) | null;
  /** Why a request can't be sent (already pending), or null. */
  blocked: string | null;
  /** "New connection" is chosen for this draft (instead of Message). */
  on: boolean;
  setOn: (on: boolean) => void;
  /** On the Message side: also send a connection request, without a note. */
  alsoRequest: boolean;
  setAlsoRequest: (on: boolean) => void;
}

/**
 * The Message (InMail) | New connection choice in the composer. It applies
 * only to a new-message draft to one person you're not connected to: that is
 * when the choice is between an InMail and a connection request (or both).
 * Starts on Message; "New request" and ⌘K (connectIntent) start it on New
 * connection for the first draft that qualifies.
 */
export function useNewConnection(conversationId: string): NewConnectionApi {
  const isDraft = conversationId.startsWith('draft-');
  const [target, setTarget] = useState<NewConnectionApi['target']>(null);
  const [alsoRequest, setAlsoRequest] = useState(false);
  // Pending requests, kept current: the list may arrive after the draft opens.
  const sent = useSentInvitations(isDraft);
  const blocked = target && sent.invitations.some((i) => i.toUrn === target.profileUrn) ? PENDING_REASON : null;
  const chosen = useUIStore((s) => !!s.newConnectionDrafts[conversationId]);
  const on = !!target && !blocked && chosen;

  useEffect(() => {
    let cancelled = false;
    setTarget(null);
    setAlsoRequest(false);
    if (!isDraft || !db) return;
    (async () => {
      let found: NewConnectionApi['target'] = null;
      try {
        const conv = await db.conversations.get(conversationId);
        const urns = conv?.participantUrns ?? [];
        // Already connected: an ordinary message, no choice at all.
        if (urns.length === 1 && !(await db.connections.get(urns[0]))) {
          const profile = await db.profiles.get(urns[0]).catch(() => undefined);
          found = {
            profileUrn: urns[0],
            name: conv?.participantNames?.[0] || 'This person',
            headline: conv?.participantHeadlines?.[0] || profile?.occupation || '',
            pictureUrl: conv?.participantPictures?.[0] || '',
          };
        }
      } catch {
        found = null;
      }
      if (cancelled) return;
      setTarget(found);
      // An intent from "New request" / ⌘K is spent on the first draft either way.
      const store = useUIStore.getState();
      if (store.connectIntent) {
        if (found) store.setNewConnection(conversationId, true);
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
    alsoRequest: !!target && !blocked && !on && alsoRequest,
    setAlsoRequest,
  };
}
