// @vitest-environment jsdom
// New message to one person you're not connected to: a small "Send as InMail |
// Connection request" line above the box. On InMail, "Also send a connection
// request" (in the box's bottom row) sends both: the InMail first, then a
// request without a note. Connections › + Add and ⌘K start on Connection request.
import '../dom-setup';

import Dexie from 'dexie';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { applySchema } from '@/db/database';
import { settleOptimistic } from '../helpers/settle';
import { makeConversation } from '../fixtures/factories';
import { useUIStore } from '@/store/ui-store';
import { setLocalStore } from '../mocks/chrome';
import { resetSentInvitationsCache } from '@/hooks/useSentInvitations';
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
/** What LinkedIn lists on Sent (pending requests). */
let linkedInSent: any[] = [];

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

const messageChoice = () => screen.findByRole('radio', { name: 'InMail' });
const connectChoice = () => screen.findByRole('radio', { name: 'Connection request' });
const sentTypes = () => bridge.mock.calls.map((c) => c[0].type);

beforeEach(async () => {
  testDb = new Dexie(`NewConn_${Date.now()}_${Math.random()}`);
  applySchema(testDb);
  await testDb.open();
  setLocalStore('connectRequestLog', []);
  resetSentInvitationsCache(); // a request sent in one test is pending in the next otherwise
  linkedInSent = [];
  bridge.mockReset();
  bridge.mockImplementation(async (m: any) => {
    if (m.type === 'SEND_INVITATION') return { success: true, data: { invitationId: 'inv-1', invitee: { name: 'Lena Ortiz' } } };
    if (m.type === 'FETCH_SENT_INVITATIONS') return { success: true, data: { invitations: linkedInSent, complete: true } };
    return { success: true, data: { conversationId: 'real-1' } };
  });
  act(() =>
    useUIStore.setState({
      toast: null, newConnectionDrafts: {}, connectIntent: false, composeNewActive: true,
      activeSection: 'inbox', focusSentInvitationId: null,
    }),
  );
});
afterEach(async () => {
  await settleOptimistic(testDb);
  if (testDb) { testDb.close(); await Dexie.delete(testDb.name); }
});

it('starts on InMail, with the subject as the first line of the box', async () => {
  await renderDraft();
  expect(await messageChoice()).toHaveAttribute('aria-checked', 'true');
  expect(await connectChoice()).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByText(/uses 1 InMail credit/i)).toBeInTheDocument();
  expect(screen.getByLabelText('InMail subject')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Reply...')).toBeInTheDocument();
});

it('Connection request: a note box with a 300 counter, no files, no subject, and Send request', async () => {
  await renderDraft();
  fireEvent.click(await connectChoice());

  expect(screen.getByTestId('send-as-note')).toHaveTextContent('Shows on Connections › Sent');
  expect(screen.queryByText(/InMail credit/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/InMail subject/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Attach a file')).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('Add a note (optional)…')).toBeInTheDocument();
  expect(screen.getByTestId('note-counter')).toHaveTextContent('0/300');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();

  // And back.
  fireEvent.click(await messageChoice());
  expect(screen.getByText(/uses 1 InMail credit/i)).toBeInTheDocument();
});

it('sends the request with the note, then lands on Connections › Sent with it selected', async () => {
  await renderDraft();
  fireEvent.click(await connectChoice());
  fireEvent.change(screen.getByLabelText('Connection request note'), { target: { value: '  Hi Lena, would love to connect.  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

  await waitFor(() => expect(useUIStore.getState().toast?.message).toBe('Connection request sent to Lena Ortiz'));
  const calls = bridge.mock.calls.map((c) => c[0]);
  expect(calls).toContainEqual({ type: 'SEND_INVITATION', profileUrn: LENA, note: 'Hi Lena, would love to connect.' });
  expect(sentTypes()).not.toContain('CREATE_CONVERSATION');
  expect(await testDb.conversations.get('draft-lena')).toBeUndefined();
  const s = useUIStore.getState();
  expect(s.composeNewActive).toBe(false);
  expect(s.activeSection).toBe('sentInvitations');
  expect(s.focusSentInvitationId).toBe('inv-1');
});

it('Enter sends the request, not an InMail', async () => {
  await renderDraft();
  fireEvent.click(await connectChoice());
  await act(async () => {
    document.dispatchEvent(new CustomEvent('inflow:send'));
  });
  await waitFor(() => expect(sentTypes()).toContain('SEND_INVITATION'));
  expect(sentTypes()).not.toContain('CREATE_CONVERSATION');
});

it('counter: amber past 200 (free accounts), red and refused past 300', async () => {
  await renderDraft();
  fireEvent.click(await connectChoice());
  const box = screen.getByLabelText('Connection request note');

  fireEvent.change(box, { target: { value: 'x'.repeat(201) } });
  expect(screen.getByTestId('note-counter')).toHaveClass('text-amber-500');
  expect(screen.getByTestId('note-counter')).toHaveAttribute('title', 'Over 200 only works on Premium');

  fireEvent.change(box, { target: { value: 'x'.repeat(301) } });
  expect(screen.getByTestId('note-counter')).toHaveClass('text-red-500');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
});

it("keeps the note when LinkedIn says no, and shows LinkedIn's reason", async () => {
  bridge.mockImplementation(async (m: any) =>
    m.type === 'FETCH_SENT_INVITATIONS'
      ? { success: true, data: { invitations: [], complete: true } }
      : { success: false, error: 'You have reached the weekly invitation limit.' },
  );
  await renderDraft();
  fireEvent.click(await connectChoice());
  fireEvent.change(screen.getByLabelText('Connection request note'), { target: { value: 'Hi Lena' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

  await waitFor(() => expect(useUIStore.getState().toast?.message).toMatch(/weekly invitation limit/));
  expect(screen.getByLabelText('Connection request note')).toHaveValue('Hi Lena');
  expect(await testDb.conversations.get('draft-lena')).toBeDefined();
  expect(useUIStore.getState().activeSection).toBe('inbox');
});

it('no choice for a connection', async () => {
  await testDb.connections.put({
    profileUrn: 'urn:li:fsd_profile:FRIEND', connectionUrn: 'c', connectedAt: 1, publicId: '',
    firstName: 'Sam', lastName: 'Reyes', fullName: 'Sam Reyes', headline: '', pictureUrl: '', syncedAt: 0,
  });
  await renderDraft({ id: 'draft-friend', urns: ['urn:li:fsd_profile:FRIEND'], names: ['Sam Reyes'] });
  expect(screen.queryByRole('radio', { name: 'Connection request' })).not.toBeInTheDocument();
  expect(screen.queryByText(/Also send a connection request/)).not.toBeInTheDocument();
});

it('no choice for several people at once', async () => {
  await renderDraft({ id: 'draft-two', urns: [LENA, 'urn:li:fsd_profile:KIT'], names: ['Lena Ortiz', 'Kit Moreno'] });
  expect(screen.queryByRole('radio', { name: 'Connection request' })).not.toBeInTheDocument();
});

it('a request already pending: Connection request and "also send" are off, and say why', async () => {
  linkedInSent = [{ id: 'p1', toUrn: 'urn:li:fsd_profile:OWEN', name: 'Owen Pratt', headline: '', pictureUrl: '', publicId: '', message: '', sentAt: 1 }];
  await renderDraft({ id: 'draft-owen', urns: ['urn:li:fsd_profile:OWEN'], names: ['Owen Pratt'] });
  await waitFor(async () => expect(await connectChoice()).toBeDisabled());
  expect(screen.getByRole('checkbox', { name: /Also send a connection request/ })).toBeDisabled();
  expect(screen.getByText(/already pending/i)).toBeInTheDocument();
});

it('⌘K opens New message with Connection request chosen', async () => {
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
  expect(await connectChoice()).toHaveAttribute('aria-checked', 'true');
  expect(useUIStore.getState().connectIntent).toBe(false); // spent on this draft
});

describe('InMail and a connection request together', () => {
  it('sends the InMail, then a request without a note', async () => {
    await renderDraft();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Also send a connection request/ }));
    fireEvent.change(screen.getByPlaceholderText('Reply...'), { target: { value: 'Hi Lena — a quick intro.' } });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('inflow:send'));
    });

    await waitFor(() => expect(useUIStore.getState().toast?.message).toBe('InMail and connection request sent to Lena Ortiz'));
    const calls = bridge.mock.calls.map((c) => c[0]).filter((c) => c.type !== 'FETCH_SENT_INVITATIONS');
    const create = calls.findIndex((c) => c.type === 'CREATE_CONVERSATION');
    const invite = calls.findIndex((c) => c.type === 'SEND_INVITATION');
    expect(create).toBeGreaterThanOrEqual(0);
    expect(invite).toBeGreaterThan(create);
    expect(calls[create]).toMatchObject({ recipientUrns: [LENA], body: 'Hi Lena — a quick intro.', inMail: { subject: '' } });
    expect(calls[invite]).toEqual({ type: 'SEND_INVITATION', profileUrn: LENA });
  });

  it("the InMail stands when the request is refused, and says why the request didn't go", async () => {
    bridge.mockImplementation(async (m: any) => {
      if (m.type === 'SEND_INVITATION') return { success: false, error: 'You have reached the weekly invitation limit.' };
      if (m.type === 'FETCH_SENT_INVITATIONS') return { success: true, data: { invitations: [], complete: true } };
      return { success: true, data: { conversationId: 'real-1' } };
    });
    await renderDraft();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Also send a connection request/ }));
    fireEvent.change(screen.getByPlaceholderText('Reply...'), { target: { value: 'Hi Lena' } });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('inflow:send'));
    });
    await waitFor(() => expect(useUIStore.getState().toast?.message).toMatch(/^InMail sent · request not sent: .*weekly invitation limit/));
    expect(sentTypes()).toContain('CREATE_CONVERSATION');
  });

  it('no request when the box is left unticked', async () => {
    await renderDraft();
    fireEvent.change(await screen.findByPlaceholderText('Reply...'), { target: { value: 'Hi Lena' } });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('inflow:send'));
    });
    await waitFor(() => expect(sentTypes()).toContain('CREATE_CONVERSATION'));
    expect(sentTypes()).not.toContain('SEND_INVITATION');
  });

  it("a failed InMail sends no request", async () => {
    bridge.mockImplementation(async (m: any) => {
      if (m.type === 'CREATE_CONVERSATION') return { success: false, error: 'No InMail credits left.' };
      if (m.type === 'FETCH_SENT_INVITATIONS') return { success: true, data: { invitations: [], complete: true } };
      return { success: true, data: { invitationId: 'inv-1' } };
    });
    await renderDraft();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Also send a connection request/ }));
    fireEvent.change(screen.getByPlaceholderText('Reply...'), { target: { value: 'Hi Lena' } });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('inflow:send'));
    });
    await waitFor(() => expect(useUIStore.getState().toast?.message).toBe('No InMail credits left.'));
    expect(sentTypes()).not.toContain('SEND_INVITATION');
  });
});

describe('AI note', () => {
  const api = (draft: string) => ({
    available: true, hideWhenUnavailable: false, enabled: true, instruction: 'ask to connect', draft,
    status: 'idle' as const, error: null, setEnabled: vi.fn(), setInstruction: vi.fn(), generate: vi.fn(), approve: vi.fn(), discard: vi.fn(),
    versions: [], versionIndex: -1, instructions: [], regenerate: vi.fn(), showVersion: vi.fn(), edit: vi.fn(),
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
