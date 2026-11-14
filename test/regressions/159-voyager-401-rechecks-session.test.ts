/**
 * Regression (with 158), the wiring: voyagerFetch runs the session re-check on a
 * 401 or 403 from LinkedIn (and only then). The caller waits for it, and gets
 * the refusal back when the session turned out fine (161 covers the other way).
 */
const recheckAfterAuthRejection = vi.fn().mockResolvedValue(undefined);
vi.mock('../../entrypoints/background/auth/session', () => ({
  invalidateSessionCache: vi.fn(),
  recheckAfterAuthRejection: () => recheckAfterAuthRejection(),
}));
vi.mock('../../entrypoints/background/auth/cookies', () => ({
  getLinkedInCookies: vi.fn().mockResolvedValue({ liAt: 'cookie-a', jsessionId: '"ajax:123"' }),
}));
vi.mock('@/lib/debug-log', () => ({ debugLog: vi.fn() }));

import { voyagerFetch } from '../../entrypoints/background/api/client';

beforeEach(() => recheckAfterAuthRejection.mockClear());

it.each([401, 403])('re-checks the session on %i', async (code) => {
  (globalThis as any).fetch = vi.fn(async () => new Response('', { status: code }));
  const res = await voyagerFetch('/voyagerMessagingGraphQL/graphql', { skipJitter: true });
  expect(res.status).toBe(code);
  expect(recheckAfterAuthRejection).toHaveBeenCalledOnce();
});

it.each([200, 404, 429, 500])('leaves the session alone on %i', async (code) => {
  (globalThis as any).fetch = vi.fn(async () => new Response(code === 200 ? '{}' : '', { status: code }));
  await voyagerFetch('/voyagerMessagingGraphQL/graphql', { skipJitter: true });
  expect(recheckAfterAuthRejection).not.toHaveBeenCalled();
});
