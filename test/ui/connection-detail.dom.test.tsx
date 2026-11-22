// @vitest-environment jsdom
// The connection detail pane shows the selected person and an Open-profile
// action, and an empty state when nothing is selected.
import '../dom-setup';

let mockConnections: any[] = [];
vi.mock('@/hooks/useConnections', () => ({
  useConnections: () => ({ connections: mockConnections, isLoading: false }),
}));
vi.mock('@/hooks/useDbGeneration', () => ({ useDbGeneration: () => 0 }));

// The pane calls useLiveQuery twice per render, in order: profile, then the
// existing conversation. Return each from a controllable variable.
let mockProfile: any = null;
let mockConv: any = null;
let liveCall = 0;
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: () => {
    const isProfile = liveCall % 2 === 0;
    liveCall++;
    return isProfile ? mockProfile : mockConv;
  },
}));

// AI availability + conversation-summary action are controllable per test.
let mockAiAvailable = false;
const summarizeSpy = vi.fn();
vi.mock('@/hooks/useRefreshConnection', () => ({
  useRefreshConnection: () => ({ refresh: vi.fn(), refreshing: false, available: mockAiAvailable }),
}));
vi.mock('@/hooks/useConversationSummary', () => ({
  useConversationSummary: () => ({
    summarize: summarizeSpy,
    summarizing: false,
    error: null,
    available: mockAiAvailable,
  }),
}));

// Message hands off to startMessageWith (tested on its own in
// test/regressions/165-message-a-connection.dom.test.tsx).
const startMessageSpy = vi.fn();
vi.mock('@/lib/start-message', () => ({ startMessageWith: (p: unknown) => startMessageSpy(p) }));

import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { ConnectionDetail } from '@/components/connections/ConnectionDetail';
import { useUIStore } from '@/store/ui-store';

const conn = {
  profileUrn: 'urn:li:fsd_profile:P1',
  connectionUrn: 'urn:li:fsd_connection:C1',
  connectedAt: Date.now() - 3 * 86400000,
  publicId: 'adalovelace',
  firstName: 'Ada',
  lastName: 'Lovelace',
  fullName: 'Ada Lovelace',
  headline: 'Mathematician',
  pictureUrl: '',
  syncedAt: 0,
};

beforeEach(() => {
  startMessageSpy.mockReset();
  mockConnections = [];
  mockProfile = null;
  mockConv = null;
  mockAiAvailable = false;
  liveCall = 0;
  summarizeSpy.mockReset();
  act(() => useUIStore.setState({ selectedConnectionUrn: null }));
});

it('shows an empty state when nothing is selected', () => {
  render(<ConnectionDetail />);
  expect(screen.getByText(/Select a connection/i)).toBeInTheDocument();
});

it('renders the selected person and opens their profile', () => {
  mockConnections = [conn];
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

  render(<ConnectionDetail />);
  expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
  expect(screen.getByText('Mathematician')).toBeInTheDocument();
  expect(screen.getByText(/connected/i)).toBeInTheDocument();

  fireEvent.click(screen.getByText(/Open LinkedIn profile/i));
  expect(openSpy).toHaveBeenCalledWith(
    'https://www.linkedin.com/in/adalovelace',
    '_blank',
    'noopener,noreferrer',
  );
  openSpy.mockRestore();
});

it('renders a cached AI summary and the connected date', () => {
  mockConnections = [
    { ...conn, aiSummary: 'Growth-equity investor at Silversmith.', summarizedAt: Date.now() },
  ];
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  expect(screen.getByText('Growth-equity investor at Silversmith.')).toBeInTheDocument();
  // The facts grid shows a formatted connected date.
  expect(screen.getByText('Connected')).toBeInTheDocument();
});

it('shows a graceful placeholder when there is no summary', () => {
  mockConnections = [conn];
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  expect(screen.getByText(/No summary available/i)).toBeInTheDocument();
});

it('says you have not messaged them when there is no conversation', () => {
  mockConnections = [conn];
  mockConv = null;
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  expect(screen.getByText(/haven.t messaged Ada yet/i)).toBeInTheDocument();
  expect(screen.queryByText(/Open conversation/i)).not.toBeInTheDocument();
  // "Say hi" starts a message to them.
  fireEvent.click(screen.getByRole('button', { name: 'Say hi' }));
  expect(startMessageSpy).toHaveBeenCalledWith(
    expect.objectContaining({ profileUrn: 'urn:li:fsd_profile:P1', name: 'Ada Lovelace' }),
  );
});

it('has a Message button first, with the LinkedIn profile next to it', () => {
  mockConnections = [conn];
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  const message = screen.getByRole('button', { name: 'Message' });
  const profile = screen.getByRole('button', { name: /Open LinkedIn profile/i });
  // Message is the main (blue) action and comes first.
  expect(message.className).toContain('btn-primary');
  expect(profile.className).not.toContain('btn-primary');
  expect(message.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(message);
  expect(startMessageSpy).toHaveBeenCalledWith({
    profileUrn: 'urn:li:fsd_profile:P1',
    name: 'Ada Lovelace',
    pictureUrl: '',
    headline: 'Mathematician',
  });
});

it('shows when you last talked instead of a separate Open conversation link', () => {
  mockConnections = [conn];
  mockConv = { id: 'conv1', participantUrns: ['urn:li:fsd_profile:P1'], lastActivityAt: Date.now() - 86400000 };
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  expect(screen.getByText(/Last message 1 day ago/i)).toBeInTheDocument();
  expect(screen.queryByText(/Open conversation/i)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Message' }).title).toMatch(/Open your chat with Ada/);
});

it('keeps a way into a group thread when that is the only one you share', async () => {
  mockConnections = [conn];
  mockConv = {
    id: 'group1',
    participantUrns: ['urn:li:fsd_profile:P1', 'urn:li:fsd_profile:P2'],
    lastActivityAt: Date.now() - 86400000,
  };
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);
  // Message would start a 1:1, so it says "Write to".
  expect(screen.getByRole('button', { name: 'Message' }).title).toMatch(/Write to Ada/);
  fireEvent.click(screen.getByRole('button', { name: 'Open group conversation' }));
  await waitFor(() => expect(useUIStore.getState().selectedConversationId).toBe('group1'));
  expect(useUIStore.getState().activeSection).toBe('inbox');
});

it('shows Summarize conversation and calls it when AI is available', () => {
  mockAiAvailable = true;
  mockConnections = [conn];
  mockConv = { id: 'conv1', participantUrns: ['urn:li:fsd_profile:P1'], lastActivityAt: 1000 };
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);

  const btn = screen.getByRole('button', { name: /^Summarize$/i });
  fireEvent.click(btn);
  expect(summarizeSpy).toHaveBeenCalledTimes(1);
  expect(summarizeSpy.mock.calls[0][0].profileUrn).toBe('urn:li:fsd_profile:P1');
  expect(summarizeSpy.mock.calls[0][1].id).toBe('conv1');
});

it('flags an outdated summary when newer messages exist', () => {
  mockAiAvailable = true;
  mockConnections = [
    { ...conn, conversationSummary: 'We discussed a term sheet.', conversationSummaryLastMsgAt: 500 },
  ];
  mockConv = { id: 'conv1', participantUrns: ['urn:li:fsd_profile:P1'], lastActivityAt: 900 };
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);

  expect(screen.getByText('We discussed a term sheet.')).toBeInTheDocument();
  expect(screen.getByText(/Outdated/i)).toBeInTheDocument();
});

it('does not flag an up-to-date summary as outdated', () => {
  mockAiAvailable = true;
  mockConnections = [
    { ...conn, conversationSummary: 'We discussed a term sheet.', conversationSummaryLastMsgAt: 900 },
  ];
  mockConv = { id: 'conv1', participantUrns: ['urn:li:fsd_profile:P1'], lastActivityAt: 900 };
  act(() => useUIStore.setState({ selectedConnectionUrn: 'urn:li:fsd_profile:P1' }));
  render(<ConnectionDetail />);

  expect(screen.getByText('We discussed a term sheet.')).toBeInTheDocument();
  expect(screen.queryByText(/Outdated/i)).not.toBeInTheDocument();
});
