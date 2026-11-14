/**
 * With 160: when the background decides LinkedIn has signed the user out, and
 * when it decides they're back. Only LinkedIn's own answer to /me flips it, a
 * rate limit or a dropped connection doesn't, and while it is set the only
 * request still made is /me.
 */
vi.mock('@/lib/debug-log', () => ({ debugLog: vi.fn() }));
let cookies: { liAt: string; jsessionId: string } | null = { liAt: 'cookie-a', jsessionId: '"ajax:1"' };
vi.mock('@/../entrypoints/background/auth/cookies', () => ({
  getLinkedInCookies: vi.fn(async () => cookies),
}));

import { getSession, invalidateSessionCache, clearCachedMemberUrn, resetAuthRecheck } from '@/../entrypoints/background/auth/session';
import { voyagerFetch } from '@/../entrypoints/background/api/client';
import {
  isSignedOut,
  setSignedOut,
  resetSignedOut,
  onSignedOutChange,
  NotSignedInError,
} from '@/../entrypoints/background/auth/signed-out';
import { applySignedOutBadge, resetSignedOutBadge, SIGNED_OUT_TITLE } from '@/../entrypoints/background/signed-out-badge';
import { setSessionStore } from '../mocks/chrome';

const ME = {
  included: [
    { $type: 'com.linkedin.voyager.identity.shared.MiniProfile', entityUrn: 'urn:li:fs_miniProfile:KIT', firstName: 'Kit', lastName: 'Moreno' },
  ],
};

/** Answers by path: /me with `me`, everything else with `other`. */
function linkedIn(me: number, other = 200) {
  const fetch = vi.fn(async (url: string) =>
    url.endsWith('/voyager/api/me')
      ? new Response(me === 200 ? JSON.stringify(ME) : '', { status: me })
      : new Response('{}', { status: other }),
  );
  (globalThis as any).fetch = fetch;
  return fetch;
}
const mePaths = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(([u]) => String(u).endsWith('/me'));

beforeEach(() => {
  resetSignedOut();
  resetAuthRecheck();
  invalidateSessionCache();
  clearCachedMemberUrn();
  cookies = { liAt: 'cookie-a', jsessionId: '"ajax:1"' };
});

describe('what flips it', () => {
  it('/me refused: signed out. /me answering: back', async () => {
    linkedIn(401);
    expect((await getSession()).authenticated).toBe(false);
    expect(isSignedOut()).toBe(true);

    linkedIn(200);
    expect((await getSession()).authenticated).toBe(true);
    expect(isSignedOut()).toBe(false);
  });

  it('no li_at cookie at all: signed out', async () => {
    cookies = null;
    linkedIn(200);
    await getSession();
    expect(isSignedOut()).toBe(true);
  });

  it('a rate limit or a dropped connection says nothing about the session', async () => {
    linkedIn(429);
    await getSession();
    expect(isSignedOut()).toBe(false);

    (globalThis as any).fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    invalidateSessionCache();
    await getSession();
    expect(isSignedOut()).toBe(false);
  });

  it('tells listeners once per change', async () => {
    const seen: boolean[] = [];
    onSignedOutChange((v) => seen.push(v));
    setSignedOut(true);
    setSignedOut(true);
    setSignedOut(false);
    expect(seen).toEqual([true, false]);
  });
});

describe('requests while signed out', () => {
  it('nothing goes to LinkedIn except the /me check', async () => {
    const fetch = linkedIn(200);
    setSignedOut(true);

    await expect(voyagerFetch('/voyagerMessagingGraphQL/graphql', { skipJitter: true })).rejects.toBeInstanceOf(NotSignedInError);
    expect(fetch).not.toHaveBeenCalled();

    await getSession(); // the user signed in again; /me is how inflow sees it
    expect(mePaths(fetch)).toHaveLength(1);
    expect(isSignedOut()).toBe(false);
  });

  it('a refusal that /me confirms is thrown as signed out, not handed back as a failure', async () => {
    linkedIn(401, 401);
    await expect(voyagerFetch('/voyagerMessagingGraphQL/graphql', { skipJitter: true })).rejects.toBeInstanceOf(NotSignedInError);
    expect(isSignedOut()).toBe(true);
  });

  it('a 403 for one forbidden action, while /me is fine, comes back as the 403', async () => {
    linkedIn(200, 403);
    const res = await voyagerFetch('/voyagerMessagingDashMessengerMessages?action=createMessage', { skipJitter: true });
    expect(res.status).toBe(403);
    expect(isSignedOut()).toBe(false);
  });
});

describe('a restarted worker', () => {
  it('stays paused: the flag is kept in session storage and read back', async () => {
    setSignedOut(true);
    expect((await chrome.storage.session.get('inflow-signed-out'))['inflow-signed-out']).toBe(true);

    vi.resetModules();
    setSessionStore('inflow-signed-out', true);
    const fresh = await import('@/../entrypoints/background/auth/signed-out');
    await fresh.signedOutRestored;
    expect(fresh.isSignedOut()).toBe(true);
  });
});

describe('toolbar badge', () => {
  beforeEach(() => {
    resetSignedOutBadge();
    vi.mocked(chrome.action.setBadgeText).mockClear();
    vi.mocked(chrome.action.setTitle).mockClear();
    vi.mocked(chrome.action.getTitle).mockResolvedValue('inflow');
  });

  it('shows a red "!" and says what to do, then puts the old tooltip back', async () => {
    expect(applySignedOutBadge(true)).toBe(true);
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: '!' });
    expect(chrome.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#DC2626' });
    await vi.waitFor(() => expect(chrome.action.setTitle).toHaveBeenLastCalledWith({ title: SIGNED_OUT_TITLE }));

    expect(applySignedOutBadge(false)).toBe(false); // the caller draws the unread count
    await vi.waitFor(() => expect(chrome.action.setTitle).toHaveBeenLastCalledWith({ title: 'inflow' }));
  });

  it('only touches the tooltip when the state changes (it runs every 5 seconds)', async () => {
    applySignedOutBadge(true);
    applySignedOutBadge(true);
    applySignedOutBadge(true);
    await vi.waitFor(() => expect(chrome.action.setTitle).toHaveBeenCalledTimes(1));
  });

  it("a worker that reads back the signed-out tooltip from a previous one doesn't keep it", async () => {
    vi.mocked(chrome.action.getTitle).mockResolvedValue(SIGNED_OUT_TITLE);
    applySignedOutBadge(false);
    await vi.waitFor(() => expect(chrome.action.setTitle).toHaveBeenCalled());
    expect(vi.mocked(chrome.action.setTitle).mock.calls.at(-1)![0].title).not.toBe(SIGNED_OUT_TITLE);
  });
});
