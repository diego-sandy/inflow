import { db } from '@/db/database';
import { sendBridgeMessage } from '@/lib/bridge';
import { isValidProfileUrn } from '@/lib/voyager-normalizer';
import { claimInviteSlot, INVITE_LIMIT_PER_DAY, INVITE_LIMIT_PER_WEEK } from '@/lib/mcp/permissions';
import { addSentInvitation, sentInvitationsSnapshot } from '@/hooks/useSentInvitations';
import type { SentInvitation } from '@/types/network';

/**
 * The longest note LinkedIn takes on a connection request with Premium. Free
 * accounts are reported to get 200 characters and only a few notes a month;
 * LinkedIn enforces that itself and its refusal is passed on.
 */
export const CONNECT_NOTE_MAX = 300;

/** Who to ask. Only the URN is needed; the rest fills the Sent row if LinkedIn leaves it out. */
export interface ConnectTarget {
  profileUrn: string;
  name?: string;
  headline?: string;
  pictureUrl?: string;
  publicId?: string;
}

function clock(t: number): string {
  return new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Why this person can't be asked, or null if they can. */
export async function connectBlocker(profileUrn: string): Promise<string | null> {
  if (db && (await db.connections.get(profileUrn))) return 'You are already connected.';
  if (sentInvitationsSnapshot().some((i) => i.toUrn === profileUrn)) return 'A request to them is already pending.';
  return null;
}

/**
 * Send one connection request and put it on the Sent list. The same path for
 * the Connect button and for Claude: Claude's are held to the daily and weekly
 * caps, the user's own are only counted toward them. Throws with a reason the
 * person (or Claude) can act on; nothing is sent when it throws before LinkedIn.
 */
export async function sendConnectionRequest(
  target: ConnectTarget,
  note: string,
  opts: { byClaude: boolean },
): Promise<SentInvitation> {
  const profileUrn = String(target.profileUrn || '').trim();
  if (!isValidProfileUrn(profileUrn)) throw new Error('That is not a LinkedIn profile URN (urn:li:fsd_profile:…).');
  const text = note.trim();
  if (text.length > CONNECT_NOTE_MAX) {
    throw new Error(`The note is ${text.length} characters; LinkedIn takes at most ${CONNECT_NOTE_MAX}.`);
  }
  const blocker = await connectBlocker(profileUrn);
  if (blocker) throw new Error(`${blocker} Nothing was sent.`);

  const slot = await claimInviteSlot({ enforce: opts.byClaude });
  if (!slot.ok) {
    const cap = slot.window === 'day' ? `${INVITE_LIMIT_PER_DAY} in the last day` : `${INVITE_LIMIT_PER_WEEK} in the last week`;
    throw new Error(`inflow has sent ${cap}, the most it lets Claude send. The next one can go ${clock(slot.nextAt)}. Nothing was sent.`);
  }

  const res = await sendBridgeMessage({ type: 'SEND_INVITATION', profileUrn, ...(text ? { note: text } : {}) });
  if (!res?.success) throw new Error(res?.error || 'LinkedIn did not accept the request.');
  const sent = res.data ?? {};
  const invitee = sent.invitee ?? {};
  const invitation: SentInvitation = {
    id: String(sent.invitationId || `local-${Date.now()}`),
    toUrn: profileUrn,
    name: invitee.name || target.name || '',
    headline: invitee.headline || target.headline || '',
    pictureUrl: invitee.pictureUrl || target.pictureUrl || '',
    publicId: invitee.publicId || target.publicId || '',
    message: text,
    sentAt: Date.now(),
  };
  addSentInvitation(invitation);
  return invitation;
}
