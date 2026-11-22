// @vitest-environment jsdom
// Connections showed who you'd talked to (and a summary) but had no way to
// start talking: the main button opened LinkedIn, and someone you'd never
// messaged only got "You haven't messaged them yet". Message (the button,
// Enter in the list, the right-click menu) opens your 1:1 chat with them, or
// a new message already addressed to them, with the cursor in the box.
import '../dom-setup';

import Dexie from 'dexie';
import { act, render, fireEvent, waitFor } from '@testing-library/react';
import { applySchema } from '@/db/database';
import { settleOptimistic } from '../helpers/settle';
import { makeConversation } from '../fixtures/factories';
import { useUIStore } from '@/store/ui-store';

const { sendBridgeMessageMock } = vi.hoisted(() => ({
  sendBridgeMessageMock: vi.fn().mockResolvedValue({ success: true, data: { count: 0 } }),
}));

let testDb: any;
vi.mock('@/db/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/db/database')>();
  return { ...original, get db() { return testDb; } };
});
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage: sendBridgeMessageMock }));
vi.mock('@/hooks/useOptimisticAction', () => ({
  useOptimisticAction: () => ({ sendMessage: vi.fn(), sendAndArchive: vi.fn(), archiveConversation: vi.fn() }),
}));
vi.mock('@/hooks/useAutocomplete', () => ({
  useAutocomplete: () => ({ suggestion: null, accept: vi.fn(), dismiss: vi.fn(), isOpen: false, isLoading: false }),
}));
vi.mock('@/hooks/useReplySuggestions', () => ({
  useReplySuggestions: () => ({ suggestions: [], isLoading: false, clear: vi.fn() }),
}));
vi.mock('@/hooks/useAutoCategorize', () => ({
  useAutoCategorize: () => ({
    categorizing: false, remaining: 0, done: 0, failed: 0, error: null,
    uncategorized: 0, mode: 'auto', retry: vi.fn(), categorizeNow: vi.fn(),
  }),
}));
vi.mock('@/hooks/useAISession', () => ({ useAISession: () => ({ available: false, predict: vi.fn() }) }));
let mockConnections: any[] = [];
vi.mock('@/hooks/useConnections', () => ({
  useConnections: () => ({ connections: mockConnections, isLoading: false }),
}));

import { startMessageWith } from '@/lib/start-message';

const DANA = 'urn:li:fsd_profile:dana';
const dana = { profileUrn: DANA, name: 'Dana Whitfield', pictureUrl: '', headline: 'Product lead' };

beforeEach(async () => {
  testDb = new Dexie(`Msg165_${Date.now()}_${Math.random()}`);
  applySchema(testDb);
  await testDb.open();
  mockConnections = [];
  act(() =>
    useUIStore.setState({
      activeSection: 'connections',
      selectedConversationId: null,
      composeNewActive: false,
      focusComposeFor: null,
      searchQuery: '',
      inboxTab: 'focused',
    }),
  );
});
afterEach(async () => {
  await settleOptimistic(testDb);
  if (testDb) { testDb.close(); await Dexie.delete(testDb.name); }
});

describe('startMessageWith', () => {
  it('opens your 1:1 chat with them, on the tab it lives in', async () => {
    await testDb.conversations.put(
      makeConversation({ id: 'c-dana', participantUrns: [DANA], archived: 1, lastActivityAt: 5 }),
    );
    await startMessageWith(dana);
    const s = useUIStore.getState();
    expect(s.activeSection).toBe('inbox');
    expect(s.inboxTab).toBe('archived');
    expect(s.selectedConversationId).toBe('c-dana');
    expect(s.focusComposeFor).toBe('c-dana');
    // No stray draft was made.
    expect(await testDb.conversations.get('draft-dana')).toBeUndefined();
  });

  it('starts a new message addressed to them when you have never talked', async () => {
    // A group thread they're in doesn't count.
    await testDb.conversations.put(
      makeConversation({ id: 'g1', participantUrns: [DANA, 'urn:li:fsd_profile:sam'] }),
    );
    await startMessageWith(dana);
    const draft = await testDb.conversations.get('draft-dana');
    expect(draft).toMatchObject({
      draft: 1,
      participantUrns: [DANA],
      participantNames: ['Dana Whitfield'],
      participantHeadlines: ['Product lead'],
      category: 'PRIMARY_INBOX',
    });
    const s = useUIStore.getState();
    expect(s.activeSection).toBe('inbox');
    expect(s.inboxTab).toBe('focused');
    expect(s.selectedConversationId).toBe('draft-dana');
    expect(s.composeNewActive).toBe(false);
    expect(s.focusComposeFor).toBe('draft-dana');
  });

  it('reopens an unsent draft to them instead of replacing it', async () => {
    await testDb.conversations.put(
      makeConversation({ id: 'draft-dana', draft: 1, participantUrns: [DANA], participantNames: ['Dana W.'], lastActivityAt: 42 }),
    );
    await startMessageWith(dana);
    const draft = await testDb.conversations.get('draft-dana');
    expect(draft.participantNames).toEqual(['Dana W.']);
    expect(draft.lastActivityAt).toBe(42);
    expect(useUIStore.getState().selectedConversationId).toBe('draft-dana');
  });
});

describe('Enter on the Connections list', () => {
  const conn = {
    profileUrn: DANA, connectionUrn: 'urn:li:fsd_connection:C1', connectedAt: Date.now() - 86400000,
    publicId: 'danawhitfield', firstName: 'Dana', lastName: 'Whitfield', fullName: 'Dana Whitfield',
    headline: 'Product lead', pictureUrl: '', syncedAt: 0,
  };

  it('Enter messages the selected person; Shift+Enter opens their profile', async () => {
    mockConnections = [conn];
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { ConnectionsList } = await import('@/components/connections/ConnectionsList');
    render(<ConnectionsList />);

    fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });
    expect(openSpy).toHaveBeenCalledWith(expect.stringContaining('danawhitfield'), '_blank', 'noopener,noreferrer');
    expect(useUIStore.getState().selectedConversationId).toBeNull();

    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(useUIStore.getState().selectedConversationId).toBe('draft-dana'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    openSpy.mockRestore();
  });
});

describe('the compose box', () => {
  it('takes the cursor when Message asks for it, then forgets the request', async () => {
    await testDb.conversations.put(
      makeConversation({ id: 'draft-dana', draft: 1, participantUrns: [DANA], participantNames: ['Dana Whitfield'] }),
    );
    const { ComposeBox } = await import('@/components/thread/ComposeBox');
    const { container } = render(
      <ComposeBox conversationId="draft-dana" messages={[]} participantNames={['Dana Whitfield']} />,
    );
    const textarea = container.querySelector('textarea')!;
    expect(document.activeElement).not.toBe(textarea);

    act(() => useUIStore.getState().requestComposeFocus('draft-dana'));
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(useUIStore.getState().focusComposeFor).toBeNull();
  });

  it('ignores a request meant for another thread', async () => {
    const { ComposeBox } = await import('@/components/thread/ComposeBox');
    const { container } = render(<ComposeBox conversationId="c-other" messages={[]} participantNames={['Sam Reyes']} />);
    act(() => useUIStore.getState().requestComposeFocus('draft-dana'));
    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).not.toBe(container.querySelector('textarea'));
    expect(useUIStore.getState().focusComposeFor).toBe('draft-dana');
  });
});
