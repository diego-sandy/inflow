import { voyagerFetch } from '../api/client';
import { getLinkedInCookies } from './cookies';
import { switchDatabase, memberIdFromUrn } from '@/db/database';
import { debugLog } from '@/lib/debug-log';
import { isTransientHttpStatus, isTransientNetworkError } from '@/lib/transient-error';
import { NotSignedInError, setSignedOut } from './signed-out';

export interface Session {
  authenticated: boolean;
  displayName?: string;
  publicId?: string;
  profilePicture?: string;
  memberUrn?: string;
}

// Cached member URN so we don't re-fetch /me on every API call
let cachedMemberUrn: string | null = null;

// TTL cache for getSession() — avoids hammering /me on rapid focus events
const SESSION_TTL_MS = 30_000;
let cachedSession: Session | null = null;
let cachedSessionAt = 0;

// Track the li_at cookie to detect account switches between /me calls
let lastLiAtValue: string | null = null;

// The last session /me confirmed, kept past the TTL and past invalidation, so a
// LinkedIn hiccup during a re-check isn't mistaken for being signed out.
// Dropped only when the account itself may have changed (clearCachedMemberUrn).
let lastGoodSession: Session | null = null;

export async function getMemberUrn(): Promise<string> {
  // Check if the LinkedIn session cookie changed (account switch)
  // before returning a cached URN — prevents querying with stale identity
  if (cachedMemberUrn) {
    const cookieChanged = await hasSessionCookieChanged();
    if (cookieChanged) {
      // Invalidate the session cache so getSession() re-hits /me, but KEEP
      // cachedMemberUrn so getSession can compare previousUrn !== newUrn and
      // actually trigger switchDatabase()/ACCOUNT_CHANGED on a real account
      // switch. Nulling it here defeated that and contaminated the old DB.
      debugLog('info', '[SESSION] li_at cookie changed — forcing /me re-check');
      invalidateSessionCache();
    } else {
      return cachedMemberUrn;
    }
  }
  const session = await getSession();
  if (!session.memberUrn) throw new Error('Not authenticated');
  return session.memberUrn;
}

export function clearCachedMemberUrn(): void {
  cachedMemberUrn = null;
  lastGoodSession = null;
}

/** Invalidate the session cache so the next getSession() hits /me. */
export function invalidateSessionCache(): void {
  cachedSession = null;
  cachedSessionAt = 0;
}

/** Check if the li_at cookie value has changed since we last saw it. */
async function hasSessionCookieChanged(): Promise<boolean> {
  try {
    const cookies = await getLinkedInCookies();
    if (!cookies) return true; // no cookies = definitely changed
    // Read-only: do NOT advance lastLiAtValue here. Only getSession() records it
    // after a SUCCESSFUL /me — if we advanced it before confirming the new
    // identity and /me then failed, the detector could never fire again and we'd
    // stay wedged on the old account.
    if (lastLiAtValue === null) return false; // first check — getSession will record it
    return cookies.liAt !== lastLiAtValue;
  } catch {
    return true; // on error, force a re-check rather than trusting a possibly-stale identity
  }
}

export async function getSession(): Promise<Session> {
  if (cachedSession && Date.now() - cachedSessionAt < SESSION_TTL_MS) {
    return cachedSession;
  }

  try {
    const res = await voyagerFetch('/me');
    if (!res.ok) {
      // Rate limited or a server error says nothing about the session: keep
      // the one we had. 401/403 (and anything else) mean signed out.
      if (isTransientHttpStatus(res.status) && (cachedSession ?? lastGoodSession)) {
        debugLog('warn', `[SESSION] /me answered ${res.status} — keeping the last session`);
        return (cachedSession ?? lastGoodSession)!;
      }
      // A refusal is LinkedIn saying there is no session. A rate limit or
      // server error with nothing cached to fall back on says nothing either way.
      if (!isTransientHttpStatus(res.status)) setSignedOut(true);
      return { authenticated: false };
    }

    const data = await res.json();
    const miniProfile = data.included?.find(
      (item: any) => item.$type === 'com.linkedin.voyager.identity.shared.MiniProfile'
    );

    // Extract the member ID from the miniProfile URN
    // e.g. "urn:li:fs_miniProfile:ACoAAAUhqQcB..." -> "ACoAAAUhqQcB..."
    const memberId = miniProfile?.entityUrn?.split(':').pop() || '';
    const memberUrn = memberId ? `urn:li:fsd_profile:${memberId}` : '';

    if (!memberUrn) {
      // /me returned 200 but carried no MiniProfile (e.g. a security checkpoint
      // or interstitial). Don't cache a useless {authenticated:true, memberUrn:''}
      // session — report unauthenticated so callers retry instead of showing an
      // empty inbox for the full 30s TTL.
      debugLog('warn', '[SESSION] /me returned no MiniProfile — treating as unauthenticated');
      setSignedOut(true);
      return { authenticated: false };
    }

    // Detect account change
    const previousUrn = cachedMemberUrn;
    cachedMemberUrn = memberUrn || null;

    // Record the current cookie so future getMemberUrn() checks can detect changes
    try {
      const cookies = await getLinkedInCookies();
      if (cookies) lastLiAtValue = cookies.liAt;
    } catch {}

    if (previousUrn && memberUrn && previousUrn !== memberUrn) {
      debugLog('info', `Account changed: ${previousUrn} → ${memberUrn}`);
      const newMemberId = memberIdFromUrn(memberUrn);
      if (newMemberId) {
        await switchDatabase(newMemberId);
      }
      // Broadcast to all UI tabs
      chrome.runtime.sendMessage({ type: 'ACCOUNT_CHANGED', memberUrn }).catch(() => {});
    }

    // Extract profile picture from MiniProfile
    const pictureArtifact = miniProfile?.picture?.['com.linkedin.common.VectorImage']
      ?.artifacts?.find((a: any) => a.width === 200 || a.width === 100)
      ?? miniProfile?.picture?.['com.linkedin.common.VectorImage']?.artifacts?.[0];
    const rootUrl = miniProfile?.picture?.['com.linkedin.common.VectorImage']?.rootUrl || '';
    const profilePicture = pictureArtifact
      ? `${rootUrl}${pictureArtifact.fileIdentifyingUrlPathSegment}`
      : undefined;

    const session: Session = {
      authenticated: true,
      memberUrn,
      displayName: `${miniProfile?.firstName || ''} ${miniProfile?.lastName || ''}`.trim() || undefined,
      publicId: miniProfile?.publicIdentifier,
      profilePicture,
    };
    cachedSession = session;
    cachedSessionAt = Date.now();
    lastGoodSession = session;
    // After the cache is filled, so anything resuming on this reads it instead
    // of asking /me again.
    setSignedOut(false);
    return session;
  } catch (err: any) {
    // Network errors (fetch failed, DNS, timeout) should NOT be treated as
    // "unauthenticated" — that would cause AuthGate to flash a login screen
    // on every transient network blip. isTransientNetworkError covers the
    // AbortSignal.timeout TimeoutError that voyagerFetch's request bound
    // produces, which the TypeError check alone missed. Only return
    // unauthenticated for errors that indicate a genuine auth problem (HTTP
    // 401/403 are handled above via res.ok check).
    if (isTransientNetworkError(err) || err?.name === 'TypeError' || err?.message?.includes('fetch')) {
      debugLog('warn', `[SESSION] Network error during /me check: ${err}`);
      // If we have a cached session, return it rather than losing auth state
      if (cachedSession ?? lastGoodSession) return (cachedSession ?? lastGoodSession)!;
    }
    // No li_at cookie at all: signed out without LinkedIn needing to say so.
    if (err instanceof NotSignedInError) setSignedOut(true);
    return { authenticated: false };
  }
}

/** At most one re-check this often, however many requests LinkedIn refuses. */
export const AUTH_RECHECK_MS = 30_000;
let lastRecheckAt = 0;
let recheckInFlight: Promise<void> | null = null;

/**
 * LinkedIn refused a request as unauthorized. That can mean the session ended
 * on LinkedIn's side while the cookie stayed (expiry, a password change, a
 * security check), which the cookie watcher can't see; or just one forbidden
 * action. Ask /me which, and if signed out, tell the open tabs so they show
 * the sign-in screen instead of failing quietly. getSession sets the
 * signed-out flag itself, which pauses the background (./signed-out).
 *
 * A caller arriving while a check runs waits for that same check, so it can
 * tell afterwards (isSignedOut) whether its own refusal meant signed out.
 */
export function recheckAfterAuthRejection(now = Date.now()): Promise<void> {
  if (recheckInFlight) return recheckInFlight;
  if (now - lastRecheckAt < AUTH_RECHECK_MS) return Promise.resolve();
  lastRecheckAt = now;
  recheckInFlight = (async () => {
    // Yield first, so recheckInFlight is set before getSession runs: a refusal
    // inside it that re-enters here then joins this check instead of starting one.
    await Promise.resolve();
    try {
      invalidateSessionCache();
      const session = await getSession();
      if (!session.authenticated) {
        debugLog('warn', '[SESSION] LinkedIn session ended — telling the app');
        chrome.runtime.sendMessage({ type: 'AUTH_LOST' }).catch(() => {});
      }
    } finally {
      recheckInFlight = null;
    }
  })();
  return recheckInFlight;
}

/** For tests. */
export function resetAuthRecheck(): void {
  lastRecheckAt = 0;
  recheckInFlight = null;
}
