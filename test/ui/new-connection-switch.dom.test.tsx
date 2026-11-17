// @vitest-environment jsdom
// New message to someone you're not connected to: the New connection switch
// turns the reply box into a connection request with an optional note. Off,
// it's the InMail it always was. "New request" and ⌘K open the same flow
// with the switch already on.
import '../dom-setup';

import Dexie from 'dexie';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { applySchema } from '@/db/database';
import { settleOptimistic } from '../helpers/settle';
import { makeConversation } from '../fixtures/factories';
import { useUIStore } from '@/store/ui-store';
import { setLocalStore } from '../mocks/chrome';
import { addSentInvitation, resetSentInvitationsCache } from '@/hooks/useSentInvitations';
import { useNewConnection } from '@/hooks/useNewConnection';
import { ComposeBox } from '@/components/thread/ComposeBox';
import { AiDraftBubble } from '@/components/thread/AiDraftBubble';
import { buildCommands } from '@/components/command-palette/commands';

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }));

let testDb: any;
vi.mock('@/db/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/db/database')>();
  return { ...original, get db() { return testDb; } };
});
vi.mock('@/hooks/useOptimisticAction', () => ({
  useOptimisticAction: () => ({ sendMessage: vi.fn(), sendAndArchive: vi.fn(), archiveConversation: vi.fn() }),
}));
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: bridge }));
vi.mock('@/hooks/useAutocomplete', () => ({
  useAutocomplete: () => ({ suggestion: null, accept: vi.fn(), dismiss: vi.fn(), isOpen: false, isLoading: false }),
}));
vi.mock('@/hooks/useReplySuggestions', () => ({
  useReplySuggestions: () => ({ suggestions: [], isLoading: false, clear: vi.fn() }),
}));

const LENA = 'urn:li:fsd_profile:LENA';

function Harness({ id }: { id: string }) {
  const connect = useNewConnection(id);
  return <ComposeBox conversationId={id} messages={[]} participantNames={['Lena Ortiz']} connect={connect} />;
}

async function renderDraft(opts: { urns?: string[]; names?: string[]; id?: string } = {}) {
  const id = opts.id ?? 'draft-lena';
  await testDb.conversations.put(
    makeConversation({
      id,
      draft: 1,
      participantUrns: opts.urns ?? [LENA],
      participantNames: opts.names ?? ['Lena Ortiz'],
      participantHeadlines: ['Pre-seed and seed investor'],
    } as any),
  );
  render(<Harness id={id} />);
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

const theSwitch = () => screen.findByRole('switch', { name: /New connection/i });

beforeEach(async () => {
  testDb = new Dexie(`NewConn_${Date.now()}_${Math.random()}`);
  applySchema(testDb);
  await testDb.open();
  setLocalStore('connectRequestLog', []);
  resetSentInvitationsCache(); // a request sent in one test is pending in the next otherwise
  bridge.mockReset();
  bridge.mockImplementation(async (m: any) =>
    m.type === 'SEND_INVITATION'
      ? { success: true, data: { invitationId: 'inv-1', invitee: { name: 'Lena Ortiz' } } }
      : { success: true, data: { conversationId: 'real-1' } },
  );
  act(() => useUIStore.setState({ toast: null, newConnectionDrafts: {}, connectIntent: false, composeNewActive: true }));
});
afterEach(async () => {
  await settleOptimistic(testDb);
  if (testDb) { testDb.close(); await Dexie.delete(testDb.name); }
});

it('starts off: the draft is the InMail it always was', async () => {
  await renderDraft();
  const sw = await theSwitch();
  expect(sw).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByText(/uses one InMail credit/i)).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Reply...')).toBeInTheDocument();
});

it('on: a note box with a 300 counter, no files, no subject, and Send request', async () => {
  await renderDraft();
  fireEvent.click(await theSwitch());

  expect(screen.queryByText(/InMail credit/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/InMail subject/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Attach a file')).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('Add a note (optional)…')).toBeInTheDocument();
  expect(screen.getByTestId('note-counter')).toHaveTextContent('0/300');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();
});

it('sends the request with the note, closes the draft and says so', async () => {
  await renderDraft();
  fireEvent.click(await theSwitch());
  fireEvent.change(screen.getByLabelText('Connection request note'), { target: { value: '  Hi Lena, would love to connect.  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

  await waitFor(() => expect(useUIStore.getState().toast?.message).toBe('Connection request sent to Lena Ortiz'));
  const calls = bridge.mock.calls.map((c) => c[0]);
  expect(calls).toContainEqual({ type: 'SEND_INVITATION', profileUrn: LENA, note: 'Hi Lena, would love to connect.' });
  expect(calls.some((c) => c.type === 'CREATE_CONVERSATION')).toBe(false);
  expect(await testDb.conversations.get('draft-lena')).toBeUndefined();
  expect(useUIStore.getState().composeNewActive).toBe(false);
});

it('Enter sends the request, not an InMail', async () => {
  await renderDraft();
  fireEvent.click(await theSwitch());
  await act(async () => {
    document.dispatchEvent(new CustomEvent('inflow:send'));
  });
  await waitFor(() => expect(bridge.mock.calls.some((c) => c[0].type === 'SEND_INVITATION')).toBe(true));
  expect(bridge.mock.calls.some((c) => c[0].type === 'CREATE_CONVERSATION')).toBe(false);
});

it('counter: amber past 200 (free accounts), red and refused past 300', async () => {
  await renderDraft();
  fireEvent.click(await theSwitch());
  const box = screen.getByLabelText('Connection request note');

  fireEvent.change(box, { target: { value: 'x'.repeat(201) } });
  expect(screen.getByTestId('note-counter')).toHaveClass('text-amber-500');
  expect(screen.getByTestId('note-counter')).toHaveAttribute('title', 'Over 200 only works on Premium');

  fireEvent.change(box, { target: { value: 'x'.repeat(301) } });
  expect(screen.getByTestId('note-counter')).toHaveClass('text-red-500');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
});

it("keeps the note when LinkedIn says no, and shows LinkedIn's reason", async () => {
  bridge.mockImplementation(async () => ({ success: false, error: 'You have reached the weekly invitation limit.' }));
  await renderDraft();
  fireEvent.click(await theSwitch());
  fireEvent.change(screen.getByLabelText('Connection request note'), { target: { value: 'Hi Lena' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

  await waitFor(() => expect(useUIStore.getState().toast?.message).toMatch(/weekly invitation limit/));
  expect(screen.getByLabelText('Connection request note')).toHaveValue('Hi Lena');
  expect(await testDb.conversations.get('draft-lena')).toBeDefined();
});

it('no switch for a connection, or for a message to several people', async () => {
  await testDb.connections.put({
    profileUrn: 'urn:li:fsd_profile:FRIEND', connectionUrn: 'c', connectedAt: 1, publicId: '',
    firstName: 'Sam', lastName: 'Reyes', fullName: 'Sam Reyes', headline: '', pictureUrl: '', syncedAt: 0,
  });
  await renderDraft({ id: 'draft-friend', urns: ['urn:li:fsd_profile:FRIEND'], names: ['Sam Reyes'] });
  expect(screen.queryByRole('switch', { name: /New connection/i })).not.toBeInTheDocument();
});

it('no switch for several people at once', async () => {
  await renderDraft({ id: 'draft-two', urns: [LENA, 'urn:li:fsd_profile:KIT'], names: ['Lena Ortiz', 'Kit Moreno'] });
  expect(screen.queryByRole('switch', { name: /New connection/i })).not.toBeInTheDocument();
});

it('a request already pending: the switch is there but off, and says why', async () => {
  addSentInvitation({ id: 'p1', toUrn: 'urn:li:fsd_profile:OWEN', name: 'Owen Pratt', headline: '', pictureUrl: '', publicId: '', message: '', sentAt: 1 });
  await renderDraft({ id: 'draft-owen', urns: ['urn:li:fsd_profile:OWEN'], names: ['Owen Pratt'] });
  const sw = await theSwitch();
  expect(sw).toBeDisabled();
  expect(screen.getByText(/already pending/i)).toBeInTheDocument();
});

it('"New request" and ⌘K open New message with the switch starting on', async () => {
  const actions = { openConnectRequest: () => useUIStore.getState().openConnectRequest() };
  const cmd = buildCommands(
    { currentTheme: 'light', isDemoActive: false, aiSuggestionsEnabled: true, inboxLabels: undefined, inboxSectionLabel: undefined, selectedInOther: false, ...actions } as any,
  ).find((c) => c.id === 'connect-request')!;
  act(() => cmd.action());
  const s = useUIStore.getState();
  expect(s.activeSection).toBe('inbox');
  expect(s.composeNewActive).toBe(true);
  expect(s.connectIntent).toBe(true);

  await renderDraft();
  expect(await theSwitch()).toHaveAttribute('aria-checked', 'true');
  expect(useUIStore.getState().connectIntent).toBe(false); // spent on this draft
});

describe('AI note', () => {
  const api = (draft: string) => ({
    available: true, hideWhenUnavailable: false, enabled: true, instruction: 'ask to connect', draft,
    status: 'idle' as const, error: null, setEnabled: vi.fn(), setInstruction: vi.fn(), generate: vi.fn(), approve: vi.fn(), discard: vi.fn(),
  });

  it('shows the count and sends the request on approval', () => {
    const note = 'Hi Lena, liked your post on seed rounds. Would love to connect.';
    const ai = api(note);
    render(<AiDraftBubble ai={ai} connectNote />);
    expect(screen.getByText('AI note · not sent')).toBeInTheDocument();
    expect(screen.getByText(`${note.length}/300`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Approve & send request/ }));
    expect(ai.approve).toHaveBeenCalled();
  });

  it("won't send a note LinkedIn would refuse", () => {
    render(<AiDraftBubble ai={api('x'.repeat(301))} connectNote />);
    expect(screen.getByRole('button', { name: /Approve & send request/ })).toBeDisabled();
  });
});
