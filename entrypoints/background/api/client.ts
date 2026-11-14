import { getLinkedInCookies } from '../auth/cookies';
import { invalidateSessionCache, recheckAfterAuthRejection } from '../auth/session';
import { debugLog } from '@/lib/debug-log';
import { isTransientHttpStatus } from '@/lib/transient-error';
import { isSignedOut, NotSignedInError } from '../auth/signed-out';

const BASE_URL = 'https://www.linkedin.com/voyager/api';

/** Abort a voyager request after this long so a hung connection can't stall sync/queue. */
const VOYAGER_TIMEOUT_MS = 20_000;

// Use declarativeNetRequest to attach cookies since fetch() forbids the Cookie header
let lastCookieValue = '';

/** Clear the cached cookie value so the next request re-installs the declarativeNetRequest rule. */
export function invalidateCookieRule(): void {
  lastCookieValue = '';
}

function randomHex(len: number): string {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Stable per-session values — generated once on service worker start, like a real page session
const PAGE_INSTANCE = `urn:li:page:messaging_thread;${randomHex(12)}`;

// Stable version for the session — real client sends the same version throughout a session
const SESSION_VERSION = (() => {
  const now = new Date();
  const major = 1;
  const minor = now.getFullYear() - 2012;
  const patch = now.getMonth() * 4000 + now.getDate() * 100 + Math.floor(Math.random() * 99);
  return `${major}.${minor}.${patch}`;
})();

/** Cached x-li-track header — stable for the entire session like the real client. */
const LI_TRACK = JSON.stringify({
  clientVersion: SESSION_VERSION,
  mpVersion: SESSION_VERSION,
  osName: 'web',
  timezoneOffset: new Date().getTimezoneOffset() * -1,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  deviceFormFactor: 'DESKTOP',
  mpName: 'voyager-web',
  displayDensity: globalThis.devicePixelRatio || 1,
  displayWidth: globalThis.screen?.width || 1920,
  displayHeight: globalThis.screen?.height || 1080,
});

export async function ensureCookieRule(): Promise<void> {
  const allCookies = await chrome.cookies.getAll({ url: 'https://www.linkedin.com' });
  const authCookies = await getLinkedInCookies();
  if (!authCookies || allCookies.length === 0) return;

  const cookieValue = allCookies.map((c) => `${c.name}=${c.value}`).join('; ');

  // Skip if already installed with same cookies
  if (cookieValue === lastCookieValue) return;

  try {
    const SET = 'set' as chrome.declarativeNetRequest.HeaderOperation;
    const XHR = 'xmlhttprequest' as chrome.declarativeNetRequest.ResourceType;
    const OTHER = 'other' as chrome.declarativeNetRequest.ResourceType;
    const MODIFY = 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType;

    // CRITICAL: initiatorDomains scopes rules to only apply to requests from
    // this extension's service worker, NOT to LinkedIn's own page requests.
    // Without this, the rules corrupt LinkedIn's normal page requests (wrong
    // Referer, replaced cookies) and break the site.
    const extDomain = chrome.runtime.id;

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1, 2],
      addRules: [
        // Rule 1: make Voyager API requests look same-origin (cookie + browser headers)
        {
          id: 1,
          priority: 1,
          action: {
            type: MODIFY,
            requestHeaders: [
              { header: 'Cookie', operation: SET, value: cookieValue },
              { header: 'Sec-Fetch-Site', operation: SET, value: 'same-origin' },
              { header: 'Sec-Fetch-Mode', operation: SET, value: 'cors' },
              { header: 'Sec-Fetch-Dest', operation: SET, value: 'empty' },
              { header: 'Origin', operation: SET, value: 'https://www.linkedin.com' },
              { header: 'Referer', operation: SET, value: 'https://www.linkedin.com/messaging/' },
            ],
          },
          condition: {
            urlFilter: '||www.linkedin.com/voyager/',
            resourceTypes: [XHR, OTHER],
            initiatorDomains: [extDomain],
          },
        },
        // Rule 2: make realtime SSE requests look same-origin
        {
          id: 2,
          priority: 2,
          action: {
            type: MODIFY,
            requestHeaders: [
              { header: 'Cookie', operation: SET, value: cookieValue },
              { header: 'Sec-Fetch-Site', operation: SET, value: 'same-origin' },
              { header: 'Sec-Fetch-Mode', operation: SET, value: 'cors' },
              { header: 'Sec-Fetch-Dest', operation: SET, value: 'empty' },
              { header: 'Origin', operation: SET, value: 'https://www.linkedin.com' },
              { header: 'Referer', operation: SET, value: 'https://www.linkedin.com/messaging/' },
            ],
          },
          condition: {
            urlFilter: '||www.linkedin.com/realtime/',
            resourceTypes: [XHR, OTHER],
            initiatorDomains: [extDomain],
          },
        },
      ],
    });
    lastCookieValue = cookieValue;
    debugLog('info', `Cookie rule installed (${allCookies.length} cookies)`);
  } catch (err) {
    debugLog('error', 'Failed to install cookie rule:', err);
  }
}

/** Small random delay (50-300ms) to space out rapid sequential requests. */
async function jitter(): Promise<void> {
  const delay = 50 + Math.random() * 250;
  return new Promise((r) => setTimeout(r, delay));
}

export interface VoyagerFetchOptions extends RequestInit {
  /** Skip the jitter delay (for user-initiated requests). */
  skipJitter?: boolean;
}

/** The one request still made while signed out: it is how inflow sees the user is back. */
const SESSION_PROBE = '/me';

/**
 * LinkedIn refused a request as unauthorized. Wait for the session re-check
 * (shared with any other refusal in flight, at most one per 30s), and if it
 * found the session over, throw instead of handing back a refusal the caller
 * would record as a failure: a scheduled message or an offline action is not
 * lost, it waits for the user to sign in again.
 */
async function onAuthRejection(path: string): Promise<void> {
  invalidateSessionCache();
  // /me's own refusal is how getSession decides; re-checking it would loop.
  if (path === SESSION_PROBE) return;
  await recheckAfterAuthRejection();
  if (isSignedOut()) throw new NotSignedInError();
}

export async function voyagerFetch(
  path: string,
  options: VoyagerFetchOptions = {}
): Promise<Response> {
  // Signed out: anything but the /me check can only be refused, so don't ask.
  if (isSignedOut() && path !== SESSION_PROBE) throw new NotSignedInError();
  const cookies = await getLinkedInCookies();
  if (!cookies) {
    throw new NotSignedInError('Not authenticated — LinkedIn cookies not found');
  }

  const csrfToken = cookies.jsessionId.replace(/"/g, '');
  const url = `${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

  await ensureCookieRule();
  if (!options.skipJitter) await jitter();

  debugLog('info', `voyagerFetch: ${url}`);

  const res = await fetch(url, {
    ...options,
    // Bound the request so a hung connection can't stall sync/queue forever.
    // (Streaming SSE uses realtimeFetch with its own AbortController, not this.)
    signal: options.signal ?? AbortSignal.timeout(VOYAGER_TIMEOUT_MS),
    headers: {
      'csrf-token': csrfToken,
      'x-restli-protocol-version': '2.0.0',
      'x-li-lang': 'en_US',
      'x-li-track': LI_TRACK,
      'x-li-page-instance': PAGE_INSTANCE,
      'x-li-deco-include-micro-schema': 'true',
      accept: 'application/vnd.linkedin.normalized+json+2.1',
      ...(options.headers || {}),
    },
  });

  const shortPath = url.split('/voyager/api/')[1]?.substring(0, 120) || url;
  if (!res.ok) {
    const clone = res.clone();
    const body = await clone.text().catch(() => '');
    // Rate limits / server hiccups recover on their own — warn, not error, so
    // they don't pile up in chrome://extensions as crashes.
    debugLog(isTransientHttpStatus(res.status) ? 'warn' : 'error', `Voyager ${res.status} ${shortPath}: responseBodyLength=${body.length}`);
    if (res.status === 401 || res.status === 403) await onAuthRejection(path);
  } else {
    debugLog('info', `Voyager ${res.status} OK: ${shortPath}`);
  }

  return res;
}

/**
 * Fetch helper for non-Voyager LinkedIn endpoints (e.g. /realtime/*).
 * Cookies and Sec-Fetch headers are injected via declarativeNetRequest rules.
 */
export async function realtimeFetch(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  if (isSignedOut()) throw new NotSignedInError();
  await ensureCookieRule();
  const cookies = await getLinkedInCookies();
  if (!cookies) throw new NotSignedInError('Not authenticated — LinkedIn cookies not found');
  const csrfToken = cookies.jsessionId.replace(/"/g, '');
  const url = `https://www.linkedin.com${path.startsWith('/') ? path : `/${path}`}`;

  const res = await fetch(url, {
    ...options,
    headers: {
      'csrf-token': csrfToken,
      'x-li-track': LI_TRACK,
      'x-li-page-instance': PAGE_INSTANCE,
      'x-li-lang': 'en_US',
      'x-restli-protocol-version': '2.0.0',
      'x-li-accept': 'application/vnd.linkedin.normalized+json+2.1',
      ...options.headers,
    },
  });
  // Same as voyagerFetch: a refusal that turns out to mean signed out throws.
  if (res.status === 401 || res.status === 403) await onAuthRejection(path);
  return res;
}
