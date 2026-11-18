// @vitest-environment jsdom
/**
 * New message search: every result says whether the person is a Connection,
 * Not connected, or has a Request pending, from what inflow already has (the
 * synced connections and the Sent list). Before, you found out only after
 * picking them. Connections are searched locally too, with their headlines.
 *
 * Picking someone you're not connected to goes straight to the compose box:
 * they can only get an InMail or a request, never a group message, so the
 * "Press Tab to start composing" step was a dead end for them.
 */
import '../dom-setup';

import Dexie from 'dexie';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { applySchema } from '@/db/database';
import { makeProfile } from '../fixtures/factories';
import { resetSentInvitationsCache } from '@/hooks/useSentInvitations';

let testDb: any;
const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }));

vi.mock('@/db/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/db/database')>();
  return { ...original, get db() { return testDb; } };
});
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: bridge }));
vi.mock('@/hooks/useCachedImage', () => ({ useCachedImage: (url?: string) => url, preloadImages: () => () => {} }));

import { NewMessageComposer } from '@/components/composer/NewMessageComposer';
import { useUIStore } from '@/store/ui-store';

const SAM = 'urn:li:fsd_profile:SAM';
const DANA = 'urn:li:fsd_profile:DANA';
const OWEN = 'urn:li:fsd_profile:OWEN';

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

async function seed({ connections = true } = {}) {
  if (connections) {
    await testDb.connections.put({
      profileUrn: SAM, connectionUrn: 'c1', connectedAt: 1, publicId: 'sam-reyes',
      firstName: 'Sam', lastName: 'Reyes', fullName: 'Sam Reyes', headline: 'Head of Ops at Tidewater', pictureUrl: '', syncedAt: 1,
    });
  }
  await testDb.profiles.bulkPut([
    makeProfile({ urn: DANA, fullName: 'Dana Whitfield', firstName: 'Dana', lastName: 'Whitfield', occupation: 'Partner at Larkspur Ventures' }),
    makeProfile({ urn: OWEN, fullName: 'Owen Pratt', firstName: 'Owen', lastName: 'Pratt', occupation: 'Founder at Quillfeather' }),
  ]);
}

beforeEach(async () => {
  testDb = new Dexie(`Labels162_${Date.now()}_${Math.random()}`);
  applySchema(testDb);
  await testDb.open();
  resetSentInvitationsCache();
  useUIStore.setState({ inboxTab: 'focused', composeNewActive: true, selectedConversationId: null, connectIntent: false });
  bridge.mockReset().mockImplementation(async (m: any) => {
    if (m.type === 'CHECK_AUTH') return { success: true, data: { memberUrn: 'urn:li:fsd_profile:SELF' } };
    if (m.type === 'TYPEAHEAD_SEARCH') return { success: true, data: [] };
    if (m.type === 'FETCH_SENT_INVITATIONS') {
      return { success: true, data: { invitations: [{ id: 'p1', toUrn: OWEN, name: 'Owen Pratt', headline: '', pictureUrl: '', publicId: '', message: '', sentAt: 1 }], complete: true } };
    }
    return { success: true };
  });
});

afterEach(async () => {
  if (testDb) { testDb.close(); await Dexie.delete(testDb.name); }
});

/** Search, and return the label on that person's row. */
async function search(q: string, name: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: q } });
  const row = (await screen.findByText(name, {}, { timeout: 2000 })).closest('button')!;
  return row.querySelector('[data-testid="recipient-status"]');
}

it('labels a connection, someone not connected, and a pending request', async () => {
  await seed();
  render(<NewMessageComposer />);

  expect(await search('sam', 'Sam Reyes')).toHaveTextContent('Connection');
  expect(screen.getByText('Head of Ops at Tidewater')).toBeInTheDocument(); // found in Connections, with its headline

  expect(await search('dana', 'Dana Whitfield')).toHaveTextContent('Not connected');
  await waitFor(async () => expect(await search('owen', 'Owen Pratt')).toHaveTextContent('Request pending'));
});

it('no labels before connections have synced, rather than calling everyone "Not connected"', async () => {
  await seed({ connections: false });
  render(<NewMessageComposer />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'dana' } });
  expect(await screen.findByText('Dana Whitfield', {}, { timeout: 2000 })).toBeInTheDocument();
  expect(screen.queryByTestId('recipient-status')).not.toBeInTheDocument();
});

it('picking someone not connected goes straight to the compose box', async () => {
  await seed();
  render(<NewMessageComposer />);
  await search('dana', 'Dana Whitfield');
  await act(async () => {
    fireEvent.click(screen.getByText('Dana Whitfield'));
  });
  await waitFor(() => expect(useUIStore.getState().composeNewActive).toBe(false));
  expect(useUIStore.getState().selectedConversationId).toMatch(/^draft-/);
});

it('picking a connection still waits for Tab, so more people can be added', async () => {
  await seed();
  render(<NewMessageComposer />);
  await search('sam', 'Sam Reyes');
  await act(async () => {
    fireEvent.click(screen.getByText('Sam Reyes'));
  });
  expect(await screen.findByText('Press Tab to start composing')).toBeInTheDocument();
  expect(useUIStore.getState().composeNewActive).toBe(true);
});
