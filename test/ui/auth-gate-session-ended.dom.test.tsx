// @vitest-environment jsdom
// When the background reports the LinkedIn session ended (AUTH_LOST), the app
// re-checks and swaps to the sign-in screen, saying the session ended rather
// than greeting you as new; signing in again brings the app back.
import '../dom-setup';

const sendBridgeMessage = vi.fn();
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: (...a: any[]) => sendBridgeMessage(...a) }));

import { render, screen, act } from '@testing-library/react';
import { AuthGate } from '@/components/common/AuthGate';

const signedIn = { success: true, data: { authenticated: true, memberUrn: 'urn:li:fsd_profile:ACoAATEST' } };
const signedOut = { success: true, data: { authenticated: false } };

/** The listener AuthGate registered for background messages. */
function backgroundSays(msg: any) {
  const calls = (chrome.runtime.onMessage.addListener as any).mock.calls;
  act(() => calls[calls.length - 1][0](msg));
}

beforeEach(() => {
  sendBridgeMessage.mockReset().mockResolvedValue(signedIn);
  (chrome.runtime.onMessage.addListener as any).mockClear();
});

it('shows the sign-in screen as soon as the background says the session ended', async () => {
  render(<AuthGate><div>app</div></AuthGate>);
  await screen.findByText('app');

  sendBridgeMessage.mockResolvedValue(signedOut);
  backgroundSays({ type: 'AUTH_LOST' });

  await screen.findByRole('heading', { name: 'Sign in to LinkedIn' });
  expect(screen.getByText(/Your LinkedIn session has ended/)).toBeInTheDocument();
  expect(screen.queryByText('app')).not.toBeInTheDocument();
});

it('comes back once you sign in again (the cookie change reaches it as ACCOUNT_CHANGED)', async () => {
  render(<AuthGate><div>app</div></AuthGate>);
  await screen.findByText('app');
  sendBridgeMessage.mockResolvedValue(signedOut);
  backgroundSays({ type: 'AUTH_LOST' });
  await screen.findByRole('heading', { name: 'Sign in to LinkedIn' });

  sendBridgeMessage.mockResolvedValue(signedIn);
  backgroundSays({ type: 'ACCOUNT_CHANGED' });
  await screen.findByText('app');
});
