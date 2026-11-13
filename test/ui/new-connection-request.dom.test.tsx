// @vitest-environment jsdom
// Connections › Sent › New request: find someone on LinkedIn, add a note, send.
// Who is already connected or already asked can't be picked, and the request
// lands on top of the Sent list. Names are made up.
import '../dom-setup';
import Dexie from 'dexie';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { switchDatabase, db } from '@/db/database';
import { InvitationsView } from '@/components/network/InvitationsView';
import { useUIStore } from '@/store/ui-store';
import { resetSentInvitationsCache } from '@/hooks/useSentInvitations';
import { buildCommands } from '@/components/command-palette/commands';
import { setLocalStore } from '../mocks/chrome';

const sendBridgeMessage = vi.fn();
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: (...a: any[]) => sendBridgeMessage(...a) }));

const KIT = 'urn:li:fsd_profile:ACoAAKIT';
const OWEN = 'urn:li:fsd_profile:ACoAAOWEN';
const LENA = 'urn:li:fsd_profile:ACoAALENA';

const sentRows = [
  { id: 's1', toUrn: OWEN, name: 'Owen Pratt', headline: 'Founder', pictureUrl: '', publicId: 'owen-p', message: '', sentAt: Date.now() - 86400_000 },
];
const people = [
  { name: 'Kit Moreno', headline: 'Head of RCM at Harbor Lane Billing', pictureUrl: '', profileUrn: KIT, publicId: '' },
  { name: 'Owen Pratt', headline: 'Founder', pictureUrl: '', profileUrn: OWEN, publicId: '' },
  { name: 'Lena Ortiz', headline: 'Clinic manager', pictureUrl: '', profileUrn: LENA, publicId: '' },
];

beforeEach(async () => {
  resetSentInvitationsCache();
  setLocalStore('connectRequestLog', []);
  sendBridgeMessage.mockReset().mockImplementation(async (msg: any) => {
    switch (msg.type) {
      case 'FETCH_SENT_INVITATIONS':
        return { success: true, data: { invitations: sentRows, complete: true } };
      case 'TYPEAHEAD_SEARCH':
        return { success: true, data: people };
      case 'SEND_INVITATION':
        return {
          success: true,
          data: { invitationId: '7000000000000000002', invitee: { name: 'Kit Moreno', headline: 'Head of RCM at Harbor Lane Billing', publicId: 'kit-m', pictureUrl: '' } },
        };
      default:
        return { success: true, data: {} };
    }
  });
  await switchDatabase('MEMBER_CONNECT_UI');
  await db!.connections.clear();
  await db!.connections.put({ profileUrn: LENA, fullName: 'Lena Ortiz' } as any);
  act(() => useUIStore.setState({ toast: null, connectRequestOpen: false, activeSection: 'sentInvitations' }));
});
afterEach(async () => {
  await Dexie.delete('InflowDB_MEMBER_CONNECT_UI').catch(() => {});
});

async function openForm() {
  render(<InvitationsView mode="sent" />);
  await screen.findByText('Owen Pratt');
  fireEvent.click(screen.getByRole('button', { name: 'New request' }));
  await screen.findByText('New connection request');
}

async function search(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Search for a person' }), { target: { value: text } });
  return screen.findByRole('listbox', { name: 'People' });
}

it('marks who is already connected or asked, and only lets you pick the rest', async () => {
  await openForm();
  const list = await search('Moreno');
  const option = (name: string) => within(list).getAllByRole('option').find((o) => o.textContent?.includes(name))!;
  expect(option('Owen Pratt')).toHaveTextContent('Pending');
  expect(option('Lena Ortiz')).toHaveTextContent('Connected');
  expect(within(option('Lena Ortiz')).getByRole('button')).toBeDisabled();
  expect(within(option('Kit Moreno')).getByRole('button')).toBeEnabled();
});

it('sends the request with the note and puts it on top of the Sent list', async () => {
  await openForm();
  const list = await search('Moreno');
  fireEvent.click(within(list).getByText('Kit Moreno'));

  const note = screen.getByLabelText(/Note/);
  fireEvent.change(note, { target: { value: 'Hi Kit, enjoyed your talk on denials.' } });
  expect(screen.getByText('37/300')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

  await waitFor(() =>
    expect(sendBridgeMessage).toHaveBeenCalledWith({ type: 'SEND_INVITATION', profileUrn: KIT, note: 'Hi Kit, enjoyed your talk on denials.' }),
  );
  // The form closes onto the new request, selected, with your note beside it.
  expect(await screen.findByText('Your note to Kit Moreno')).toBeInTheDocument();
  expect(screen.getByText('Hi Kit, enjoyed your talk on denials.')).toBeInTheDocument();
  expect(useUIStore.getState().toast?.message).toBe('Connection request sent to Kit Moreno');
  expect(useUIStore.getState().sentInvitationsCount).toBe(2);
  expect(useUIStore.getState().connectRequestOpen).toBe(false);
});

it("can't send a note over 300 characters", async () => {
  await openForm();
  fireEvent.click(within(await search('Moreno')).getByText('Kit Moreno'));
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'x'.repeat(301) } });
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
});

it("shows LinkedIn's refusal and keeps the form and the note", async () => {
  sendBridgeMessage.mockImplementation(async (msg: any) =>
    msg.type === 'SEND_INVITATION'
      ? { success: false, error: 'LinkedIn refused the request: Invitation limit reached' }
      : msg.type === 'TYPEAHEAD_SEARCH'
        ? { success: true, data: people }
        : { success: true, data: { invitations: sentRows, complete: true } },
  );
  await openForm();
  fireEvent.click(within(await search('Moreno')).getByText('Kit Moreno'));
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'Hi Kit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Invitation limit reached');
  expect(screen.getByLabelText(/Note/)).toHaveValue('Hi Kit');
});

it('⌘K "Send a connection request" opens the form on Sent; leaving the section closes it', () => {
  act(() => useUIStore.setState({ activeSection: 'inbox' }));
  const openConnectRequest = () => useUIStore.getState().openConnectRequest();
  const actions = new Proxy(
    { currentTheme: 'light', isDemoActive: false, aiSuggestionsEnabled: true, inboxLabels: undefined, inboxSectionLabel: undefined, selectedInOther: false, openConnectRequest } as any,
    { get: (t, k) => (k in t ? t[k] : () => {}) },
  );
  act(() => buildCommands(actions).find((c) => c.label === 'Send a connection request')!.action());
  expect(useUIStore.getState().activeSection).toBe('sentInvitations');
  expect(useUIStore.getState().connectRequestOpen).toBe(true);
  act(() => useUIStore.getState().setActiveSection('inbox'));
  expect(useUIStore.getState().connectRequestOpen).toBe(false);
});
