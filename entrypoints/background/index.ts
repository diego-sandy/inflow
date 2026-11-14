import { setupMessageRouter } from './messages';
import { setupPoller } from './sync/poller';
import { startRealtime, stopRealtime } from './realtime/sse-client';
import { drainActionQueue } from './action-queue';
import { debugLog } from '@/lib/debug-log';
import { db, switchDatabase, memberIdFromUrn } from '@/db/database';
import { getSession, invalidateSessionCache, clearCachedMemberUrn } from './auth/session';
import { invalidateCookieRule } from './api/client';
import { clearSuppression } from './realtime/mark-read-suppression';
import { clearSendQueue } from './send-queue';
import { countUnreadFocused } from '@/lib/inbox-filters';
import { openAppTab } from './open-app-tab';
import { setupUpdateChecker } from './update-check';
import { setupAutoSend } from './auto-send';
import { handleInstalled } from './on-installed';
import { isSignedOut, onSignedOutChange, signedOutRestored } from './auth/signed-out';
import { applySignedOutBadge } from './signed-out-badge';

/** Count unread Focused-tab conversations and update the toolbar badge.
 *  Uses the same predicate as the Focused list (isFocusedConversation) so the
 *  badge can never disagree with what the list shows. */
async function updateBadge() {
  // Signed out wins: the unread count is stale anyway, and the "!" is the
  // only way to notice when inflow's tab isn't in front.
  if (applySignedOutBadge(isSignedOut())) return;
  try {
    const count = await countUnreadFocused(db);
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
  } catch {
    // silently ignore — DB may not be ready yet
  }
}

import { markDbReady } from './db-ready';

export default defineBackground(() => {
  debugLog('info', 'Background service worker started');
  setupMessageRouter();

  // Check GitHub Releases for a newer version (independent of account/DB state).
  setupUpdateChecker();
  // No-op unless the user turned auto-send on; the tick reads the setting.
  setupAutoSend();

  // Signed out: stop the live connection now; sync, scheduled sends and the
  // offline queue check the flag themselves. Signed back in: pick up again.
  onSignedOutChange((signedOut) => {
    void updateBadge();
    if (signedOut) stopRealtime();
    else void resumeAfterSignIn();
  });

  // Fetch session first to point DB at the correct account, then start sync
  (async () => {
    // A restarted worker that was paused stays paused without asking /me:
    // the cookie watcher and the inflow tab's own check say when to resume.
    await signedOutRestored;
    if (isSignedOut()) {
      debugLog('info', 'Signed out of LinkedIn — staying paused until sign-in');
    } else {
      try {
        const session = await getSession();
        if (session.authenticated && session.memberUrn) {
          const memberId = memberIdFromUrn(session.memberUrn);
          if (memberId) {
            await switchDatabase(memberId);
            debugLog('info', `DB initialized for account ${memberId}`);
          }
        }
      } catch (err) {
        debugLog('error', `Failed to init account DB on startup: ${err}`);
      }
    }

    markDbReady();

    // Start sync subsystems after DB is pointed at the right account
    setupPoller();
    startRealtime();

    // Drain any actions queued while offline
    drainActionQueue().catch((err) => {
      debugLog('error', `[STARTUP] Failed to drain action queue: ${err}`);
    });
  })();

  // Update badge on startup and periodically
  updateBadge();
  setInterval(updateBadge, 5_000);

  // -----------------------------------------------------------------------
  // Proactive account-switch detection via cookie monitoring
  // -----------------------------------------------------------------------
  let cookieChangeDebounce: ReturnType<typeof setTimeout> | null = null;

  chrome.cookies.onChanged.addListener((changeInfo) => {
    // Only care about the li_at auth cookie on linkedin.com
    if (changeInfo.cookie.name !== 'li_at') return;
    if (!changeInfo.cookie.domain.includes('linkedin.com')) return;

    debugLog('info', `[COOKIE] li_at cookie ${changeInfo.removed ? 'removed' : 'changed'} (cause: ${changeInfo.cause})`);

    // Debounce — login/logout can fire multiple cookie events in quick succession
    if (cookieChangeDebounce) clearTimeout(cookieChangeDebounce);
    cookieChangeDebounce = setTimeout(() => {
      cookieChangeDebounce = null;
      handleCookieChange();
    }, 500);
  });

  /** Back from being signed out: point at the account, restart what stopped. */
  async function resumeAfterSignIn() {
    try {
      // Cached by the /me that just cleared the flag: no extra request.
      const session = await getSession();
      const memberId = session.memberUrn ? memberIdFromUrn(session.memberUrn) : null;
      if (memberId) await switchDatabase(memberId);
    } catch (err) {
      debugLog('error', `[SESSION] Failed to reopen the account after sign-in: ${err}`);
    }
    startRealtime();
    drainActionQueue().catch((err) => {
      debugLog('error', `[SESSION] Failed to drain action queue after sign-in: ${err}`);
    });
    // Sync and scheduled sends resume on their next alarm (within a minute).
  }

  async function handleCookieChange() {
    // 1. Invalidate all caches so nothing uses stale identity
    invalidateSessionCache();
    clearCachedMemberUrn();
    invalidateCookieRule();
    clearSuppression();
    clearSendQueue();

    // 2. Re-fetch identity from /me
    try {
      const session = await getSession();
      if (session.authenticated && session.memberUrn) {
        const memberId = memberIdFromUrn(session.memberUrn);
        if (memberId) {
          await switchDatabase(memberId);
          debugLog('info', `[COOKIE] Switched DB to account ${memberId}`);
        }
      }
    } catch (err) {
      debugLog('error', `[COOKIE] Failed to re-check session: ${err}`);
    }

    // 3. Restart SSE so it connects with the new account's cookies
    stopRealtime();
    startRealtime();

    // 4. Notify UI tabs to reload
    chrome.runtime.sendMessage({ type: 'ACCOUNT_CHANGED' }).catch(() => {});
  }

  // Open the app tab when the toolbar icon is clicked (no popup)
  chrome.action.onClicked.addListener(() => openAppTab());

  // Open/focus the app tab when a native notification is clicked, and jump to
  // the conversation it was for. The notification ID is the conversation ID
  // (see showNativeNotification in the realtime event handler).
  chrome.notifications.onClicked.addListener((notificationId) => {
    chrome.notifications.clear(notificationId);
    openAppTab({ conversationId: notificationId });
  });

  chrome.runtime.onInstalled.addListener((details) => {
    void handleInstalled(details);
  });
});
