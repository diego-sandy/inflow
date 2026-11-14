/**
 * The toolbar icon while LinkedIn has signed the user out: a red "!" and a
 * tooltip saying what to do, so it's noticed even when inflow's tab isn't in
 * front. The unread count comes back on its own once signed in again.
 */

export const SIGNED_OUT_BADGE = '!';
export const SIGNED_OUT_BADGE_COLOR = '#DC2626';
export const SIGNED_OUT_TITLE = 'inflow: LinkedIn signed you out. Sign in on linkedin.com to pick up again.';

/** The tooltip last set, so it is only touched when the state changes. */
let shownSignedOut: boolean | null = null;
/** The tooltip Chrome showed before the first change, put back on sign-in. */
let normalTitle: Promise<string> | null = null;

/**
 * Read the current tooltip once. Chrome's docs don't say what an action with
 * no default_title shows, so rather than guess, keep whatever it was. A worker
 * restarted while signed out may read our own text back; then use the name.
 */
function readNormalTitle(): Promise<string> {
  const fallback = () => chrome.runtime.getManifest?.()?.name ?? 'inflow';
  normalTitle ??= Promise.resolve(chrome.action.getTitle?.({}))
    .then((t) => (t && t !== SIGNED_OUT_TITLE ? t : fallback()))
    .catch(fallback);
  return normalTitle;
}

/**
 * Show or clear the signed-out badge. Returns true when it is showing, in which
 * case the caller leaves the badge alone; false means draw the usual count.
 */
export function applySignedOutBadge(signedOut: boolean): boolean {
  try {
    if (signedOut) {
      chrome.action.setBadgeText({ text: SIGNED_OUT_BADGE });
      chrome.action.setBadgeBackgroundColor({ color: SIGNED_OUT_BADGE_COLOR });
    }
    if (shownSignedOut !== signedOut) {
      shownSignedOut = signedOut;
      // Also on a worker's first call while signed in: a tooltip left from an
      // earlier worker's pause reads back as ours and is replaced.
      void readNormalTitle().then((normal) => {
        // State may have flipped again while reading; set what is current.
        chrome.action.setTitle?.({ title: shownSignedOut ? SIGNED_OUT_TITLE : normal });
      });
    }
  } catch {
    // Badge APIs can be missing in odd contexts; the pause works without it.
  }
  return signedOut;
}

/** For tests. */
export function resetSignedOutBadge(): void {
  shownSignedOut = null;
  normalTitle = null;
}
