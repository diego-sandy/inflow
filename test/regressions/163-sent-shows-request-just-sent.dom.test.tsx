// @vitest-environment jsdom
/**
 * Connections › Sent lists the requests you've sent; it is no longer where
 * you start one (that's New message, choosing New connection). After sending
 * a request you land here with it selected, its note on the right, instead of
 * on an empty screen.
 */
import '../dom-setup';

import { render, screen, waitFor, act } from '@testing-library/react';
import { resetSentInvitationsCache } from '@/hooks/useSentInvitations';

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }));
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: bridge }));

import { InvitationsView } from '@/components/network/InvitationsView';
import { useUIStore } from '@/store/ui-store';

const inv = (id: string, name: string, message: string, sentAt: number) => ({
  id, toUrn: `urn:li:fsd_profile:${id}`, name, headline: '', pictureUrl: '', publicId: '', message, sentAt,
});

beforeEach(() => {
  resetSentInvitationsCache();
  bridge.mockReset().mockImplementation(async (m: any) =>
    m.type === 'FETCH_SENT_INVITATIONS'
      ? {
          success: true,
          data: {
            invitations: [inv('A', 'Kit Moreno', 'Hi Kit', 3000), inv('B', 'Lena Ortiz', 'Hi Lena, would love to connect.', 2000)],
            complete: true,
          },
        }
      : { success: true, data: { invitations: [] } },
  );
  act(() => useUIStore.setState({ focusSentInvitationId: null }));
});

it('has no New request button', async () => {
  render(<InvitationsView mode="sent" />);
  await screen.findByText('Kit Moreno');
  expect(screen.queryByRole('button', { name: 'New request' })).not.toBeInTheDocument();
});

it('selects the request just sent, even when it is not the newest listed', async () => {
  act(() => useUIStore.getState().showSentInvitation('B'));
  expect(useUIStore.getState().activeSection).toBe('sentInvitations');

  render(<InvitationsView mode="sent" />);
  await waitFor(() => expect(screen.getByText('Your note to Lena Ortiz')).toBeInTheDocument());
  expect(screen.getByText('Hi Lena, would love to connect.')).toBeInTheDocument();
  expect(useUIStore.getState().focusSentInvitationId).toBeNull(); // used up
});

it('without one, the newest is selected as before', async () => {
  render(<InvitationsView mode="sent" />);
  await waitFor(() => expect(screen.getByText('Your note to Kit Moreno')).toBeInTheDocument());
});
