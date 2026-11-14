/**
 * Whether LinkedIn has signed the user out, as the background last saw it.
 *
 * While it is set, nothing inflow does on its own goes to LinkedIn: sync skips
 * its ticks, the live connection stops, scheduled messages wait instead of
 * failing, offline actions stay queued, and Claude's actions are refused. The
 * only request still allowed is /me, which is how inflow notices the user is
 * back — and it is only made when something prompts it (the li_at cookie
 * changing, or the inflow tab checking), never on a timer.
 *
 * Set by getSession when /me says definitively that there is no session, and
 * cleared by getSession when /me answers with one. Kept in
 * chrome.storage.session so a restarted service worker stays paused instead
 * of starting up and hitting LinkedIn again; that storage clears when Chrome
 * restarts, so a fresh browser always starts with a real check.
 */
import { debugLog } from '@/lib/debug-log';

const STORAGE_KEY = 'inflow-signed-out';

/** What callers see when they reach for LinkedIn while signed out. */
export const SIGNED_OUT_MESSAGE = 'LinkedIn has signed you out. Sign in again on linkedin.com and inflow picks up where it left off.';

/** Thrown instead of making a LinkedIn request that can only be refused. */
export class NotSignedInError extends Error {
  constructor(message = SIGNED_OUT_MESSAGE) {
    super(message);
    this.name = 'NotSignedInError';
  }
}

let signedOut = false;
/** Set once anything decides the state, so a late restore can't overwrite it. */
let decided = false;
const listeners = new Set<(signedOut: boolean) => void>();

/** Resolves once the state saved by an earlier service worker is read back. */
export const signedOutRestored: Promise<void> = (async () => {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.session) return;
    const result = await chrome.storage.session.get(STORAGE_KEY);
    if (!decided && result?.[STORAGE_KEY] === true) signedOut = true;
  } catch {}
})();

export function isSignedOut(): boolean {
  return signedOut;
}

export function setSignedOut(value: boolean): void {
  decided = true;
  if (signedOut === value) return;
  signedOut = value;
  debugLog(value ? 'warn' : 'info', value
    ? '[SESSION] Signed out — pausing everything that talks to LinkedIn'
    : '[SESSION] Signed back in — resuming');
  try {
    chrome.storage?.session?.set({ [STORAGE_KEY]: value })?.catch?.(() => {});
  } catch {}
  for (const listener of listeners) {
    try {
      listener(value);
    } catch {}
  }
}

/** Called on every change of state, with the new state. Returns an unsubscribe fn. */
export function onSignedOutChange(listener: (signedOut: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests. */
export function resetSignedOut(): void {
  signedOut = false;
  decided = false;
  listeners.clear();
}
