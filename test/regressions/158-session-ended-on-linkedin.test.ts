/**
 * Regression: when LinkedIn ended the session on its side (expiry, a password
 * change, a security check), the li_at cookie stayed, so the cookie watcher
 * never fired; inflow only re-checked /me when its tab regained focus. While
 * you worked in it, every request came back 401 and nothing said why.
 *
 * Fix: a 401/403 from LinkedIn triggers one /me re-check (throttled, and safe
 * against /me's own 401), and if the session is gone the background tells the
 * app (AUTH_LOST), which shows the sign-in screen. A rate limit or server error
 * on that re-check keeps the session it had, so a hiccup isn't a sign-out.
 */
const voyagerFetch = vi.fn();
vi.mock('../../entrypoints/background/api/client', () => ({
  voyagerFetch: (...args: any[]) => voyagerFetch(...args),
}));
vi.mock('../../entrypoints/background/auth/cookies', () => ({
  getLinkedInCookies: vi.fn().mockResolvedValue({ liAt: 'cookie-a', jsessionId: 'ajax:123' }),
}));
vi.mock('@/db/database', async (importOriginal) => ({
  ...((await importOriginal()) as any),
  switchDatabase: vi.fn(),
}));
vi.mock('@/lib/debug-log', () => ({ debugLog: vi.fn() }));

import {
  getSession,
  invalidateSessionCache,
  clearCachedMemberUrn,
  recheckAfterAuthRejection,
  resetAuthRecheck,
  AUTH_RECHECK_MS,
} from '../../entrypoints/background/auth/session';

function me() {
  return new Response(
    JSON.stringify({
      included: [{ $type: 'com.linkedin.voyager.identity.shared.MiniProfile', entityUrn: 'urn:li:fs_miniProfile:ACoAATEST', firstName: 'Test', lastName: 'User' }],
    }),
    { status: 200 },
  );
}
const status = (n: number) => new Response('', { status: n });
const authLost = () => (chrome.runtime.sendMessage as any).mock.calls.filter(([m]: any[]) => m?.type === 'AUTH_LOST');

beforeEach(async () => {
  voyagerFetch.mockReset();
  (chrome.runtime.sendMessage as any).mockClear();
  invalidateSessionCache();
  clearCachedMemberUrn();
  resetAuthRecheck();
  // Signed in to begin with.
  voyagerFetch.mockResolvedValueOnce(me());
  expect((await getSession()).authenticated).toBe(true);
});

it('tells the app when /me confirms the session is gone', async () => {
  voyagerFetch.mockResolvedValueOnce(status(401));
  await recheckAfterAuthRejection();
  expect(voyagerFetch).toHaveBeenLastCalledWith('/me');
  expect(authLost()).toHaveLength(1);
});

it('says nothing when the session is fine (one forbidden action, not a sign-out)', async () => {
  voyagerFetch.mockResolvedValueOnce(me());
  await recheckAfterAuthRejection();
  expect(authLost()).toHaveLength(0);
});

it('treats a rate limit or server error on the re-check as a hiccup, not a sign-out', async () => {
  voyagerFetch.mockResolvedValueOnce(status(429));
  await recheckAfterAuthRejection();
  expect(authLost()).toHaveLength(0);
  expect((await getSession()).authenticated).toBe(true);
});

it('checks at most once per window, however many requests are refused', async () => {
  voyagerFetch.mockResolvedValue(status(401));
  const now = Date.now();
  await Promise.all([recheckAfterAuthRejection(now), recheckAfterAuthRejection(now), recheckAfterAuthRejection(now + 1000)]);
  expect(voyagerFetch.mock.calls.filter(([p]) => p === '/me')).toHaveLength(2); // the sign-in above + one re-check
  await recheckAfterAuthRejection(now + AUTH_RECHECK_MS + 1);
  expect(voyagerFetch.mock.calls.filter(([p]) => p === '/me')).toHaveLength(3);
});

it('a 401 from /me while re-checking does not start another re-check', async () => {
  // As voyagerFetch does: a 401 response triggers the re-check from inside it.
  voyagerFetch.mockImplementationOnce(async () => {
    void recheckAfterAuthRejection(Date.now() + 10 * AUTH_RECHECK_MS);
    return status(401);
  });
  await recheckAfterAuthRejection();
  expect(voyagerFetch.mock.calls.filter(([p]) => p === '/me')).toHaveLength(2);
});
