import { voyagerFetch } from './client';
import { debugLog } from '@/lib/debug-log';
import { pickArtifact } from '@/lib/voyager-image';

/**
 * Received connection invitations (classic relationships API — the same
 * endpoint voyager-web's My Network page uses).
 *
 * `includeInsights=true` carries the shared-connections insight ("Sarah Chen and
 * 11 other shared connections") shown under each request — same request, one
 * response, no extra cost.
 */
export async function fetchInvitationsRaw(start = 0, count = 40): Promise<any> {
  const res = await voyagerFetch(
    `/relationships/invitationViews?q=receivedInvitation&start=${start}&count=${count}&includeInsights=true`,
  );
  if (!res.ok) {
    debugLog('error', `fetchInvitationsRaw failed: ${res.status}`);
    throw new Error(`fetchInvitations failed: ${res.status}`);
  }
  return res.json();
}

/** Accept or ignore an invitation. Requires the sharedSecret from the list response. */
export async function respondToInvitation(
  invitationId: string,
  sharedSecret: string,
  action: 'accept' | 'ignore',
): Promise<void> {
  const res = await voyagerFetch(`/relationships/invitations/${invitationId}?action=${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      invitationId,
      invitationSharedSecret: sharedSecret,
      isGenericInvitation: false,
    }),
    skipJitter: true,
  });
  if (!res.ok) {
    debugLog('error', `respondToInvitation (${action}) failed: ${res.status}`);
    throw new Error(`Invitation ${action} failed: ${res.status}`);
  }
}

/**
 * One page of the user's pending SENT invitations. Upstream concluded Voyager
 * no longer serves these and read LinkedIn's web page instead, but only tried
 * `sentInvitationViews` (404); the V2 view answers, in the same normalized
 * format as the other relationship endpoints. Verified live on 2026-10-30.
 */
export async function fetchSentInvitationsRaw(start = 0, count = 10): Promise<any> {
  const res = await voyagerFetch(
    `/relationships/sentInvitationViewsV2?q=invitationType&invitationType=CONNECTION&start=${start}&count=${count}`,
  );
  if (!res.ok) {
    debugLog('error', `fetchSentInvitationsRaw failed: ${res.status}`);
    const err = new Error(`fetchSentInvitations failed: ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** What LinkedIn hands back for a request it accepted. */
export interface SentInvitationResult {
  /** Numeric invitation id (tail of urn:li:fsd_invitation:...). */
  invitationId: string;
  /** The person as LinkedIn returns them with it; empty strings if absent. */
  invitee: { name: string; headline: string; publicId: string; pictureUrl: string };
}

/**
 * Send a connection request, with an optional note. The request is the one
 * linkedin.com makes from a profile's Connect button (captured 2026-11-13):
 * verifyQuotaAndCreateV2 checks the weekly allowance and creates the request
 * in one call, and the decoration returns the invitee, so the Sent list can
 * show it without a refetch. Never retried: a second POST is a second request.
 */
export async function sendInvitation(profileUrn: string, note?: string): Promise<SentInvitationResult> {
  const message = (note || '').trim();
  const res = await voyagerFetch(
    '/voyagerRelationshipsDashMemberRelationships?action=verifyQuotaAndCreateV2' +
      '&decorationId=com.linkedin.voyager.dash.deco.relationships.InvitationCreationResultWithInvitee-3',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        invitee: { inviteeUnion: { memberProfile: profileUrn } },
        ...(message ? { customMessage: message } : {}),
      }),
      skipJitter: true,
    },
  );
  if (!res.ok) {
    debugLog('error', `sendInvitation failed: ${res.status}`);
    throw new Error(await invitationError(res));
  }
  const body = await res.json().catch(() => ({}));
  const value = body?.data?.value ?? body?.value ?? {};
  const invitationUrn: string = value.invitationUrn || value['*invitation'] || '';
  const profile = (body?.included || []).find(
    (e: any) => e?.$type === 'com.linkedin.voyager.dash.identity.profile.Profile' && e.entityUrn === profileUrn,
  );
  let pictureUrl = '';
  const vector = profile?.profilePicture?.displayImageReference?.vectorImage;
  if (vector?.rootUrl && vector?.artifacts?.length) {
    const artifact = pickArtifact(vector.artifacts, 100);
    if (artifact?.fileIdentifyingUrlPathSegment) pictureUrl = `${vector.rootUrl}${artifact.fileIdentifyingUrlPathSegment}`;
  }
  return {
    invitationId: invitationUrn.split(':').pop() || '',
    invitee: {
      name: `${profile?.firstName || ''} ${profile?.lastName || ''}`.trim(),
      headline: profile?.headline || '',
      publicId: profile?.publicIdentifier || '',
      pictureUrl,
    },
  };
}

/** A refusal in words: LinkedIn's own message when it gives one. */
async function invitationError(res: Response): Promise<string> {
  if (res.status === 429) return 'LinkedIn is limiting connection requests right now. Try again later.';
  let detail = '';
  try {
    const err = await res.json();
    detail = String(err?.data?.message || err?.message || '').trim();
  } catch {
    // Not JSON: the status alone will do.
  }
  return detail
    ? `LinkedIn refused the request: ${detail}`
    : `LinkedIn refused the request (${res.status}). You may have reached LinkedIn's weekly limit, or already have a request pending with them.`;
}
