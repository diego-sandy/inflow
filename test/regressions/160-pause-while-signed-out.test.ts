/**
 * Regression: after LinkedIn signed the user out, the background kept going —
 * sync every 30s, the live connection retrying forever, and worst, a scheduled
 * message coming due was sent, refused, and marked failed. While signed out
 * each of these now waits, and nothing reaches LinkedIn.
 */
import { switchDatabase, db } from '@/db/database';
import { makePendingAction } from '../fixtures/factories';

vi.mock('@/lib/debug-log', () => ({ debugLog: vi.fn() }));

const sendMessage = vi.fn(async () => undefined);
const createConversation = vi.fn(async () => ({ conversationId: 'c-new' }));
vi.mock('@/../entrypoints/background/api/messages', () => ({
  sendMessage: (...a: any[]) => sendMessage(...a),
  createConversation: (...a: any[]) => createConversation(...a),
  editMessage: vi.fn(),
  reactWithEmoji: vi.fn(),
  recallMessage: vi.fn(),
}));

const archiveConversation = vi.fn(async () => undefined);
vi.mock('@/../entrypoints/background/api/conversations', async (orig) => ({
  ...((await orig()) as any),
  archiveConversation: (...a: any[]) => archiveConversation(...a),
}));

const realtimeFetch = vi.fn(async () => new Response('', { status: 401 }));
vi.mock('@/../entrypoints/background/api/client', async (orig) => ({
  ...((await orig()) as any),
  realtimeFetch: (...a: any[]) => realtimeFetch(...a),
}));

const syncConversations = vi.fn(async () => undefined);
vi.mock('@/../entrypoints/background/sync/sync-engine', () => ({
  syncConversations: (...a: any[]) => syncConversations(...a),
}));
vi.mock('@/../entrypoints/background/sync/sync-backfill', () => ({
  backfillBatch: vi.fn(async () => 0),
  recoverStuckItems: vi.fn(async () => undefined),
}));

vi.mock('@/lib/send-settings', () => ({
  getAutoSendScheduled: async () => true,
  getConfirmRecipient: async () => false,
}));

import { setSignedOut, resetSignedOut, NotSignedInError } from '@/../entrypoints/background/auth/signed-out';
import { runAutoSendTick } from '@/../entrypoints/background/auto-send';
import { drainActionQueue } from '@/../entrypoints/background/action-queue';
import { startRealtime, stopRealtime } from '@/../entrypoints/background/realtime/sse-client';
import { setupSyncCoordinator } from '@/../entrypoints/background/sync/sync-coordinator';

const NOW = 5_000_000;
const due = (over: any = {}) => ({
  id: 'due-' + Math.random().toString(36).slice(2),
  conversationId: 'c1',
  recipientUrns: ['urn:li:fsd_profile:DANA'],
  recipientName: 'Dana Whitfield',
  body: 'Following up',
  status: 'scheduled' as const,
  scheduledAt: NOW - 1000,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

beforeEach(async () => {
  resetSignedOut();
  await switchDatabase('pause-' + Math.random().toString(36).slice(2));
  sendMessage.mockReset().mockResolvedValue(undefined);
  archiveConversation.mockReset().mockResolvedValue(undefined);
  realtimeFetch.mockClear();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

afterEach(() => stopRealtime());

describe('scheduled messages', () => {
  it('a message that comes due while signed out waits, not failed, and nothing is sent', async () => {
    setSignedOut(true);
    await db!.scheduledMessages.add(due({ id: 'm1' }) as any);

    await runAutoSendTick(NOW);

    expect(sendMessage).not.toHaveBeenCalled();
    expect((await db!.scheduledMessages.get('m1'))!.status).toBe('scheduled');
  });

  it('goes out on the first tick after signing in again', async () => {
    setSignedOut(true);
    await db!.scheduledMessages.add(due({ id: 'm1' }) as any);
    await runAutoSendTick(NOW);

    setSignedOut(false);
    await runAutoSendTick(NOW + 60_000);

    expect(sendMessage).toHaveBeenCalledOnce();
    expect((await db!.scheduledMessages.get('m1'))!.status).toBe('sent');
  });

  it('when the session ends under a send, that one and the rest go back to waiting', async () => {
    await db!.scheduledMessages.bulkAdd([due({ id: 'a', scheduledAt: NOW - 2000 }), due({ id: 'b' })] as any);
    sendMessage.mockImplementationOnce(async () => {
      setSignedOut(true); // what voyagerFetch's 401 + /me re-check does
      throw new NotSignedInError();
    });

    await runAutoSendTick(NOW);

    expect(sendMessage).toHaveBeenCalledOnce();
    const rows = await db!.scheduledMessages.toArray();
    expect(rows.map((r) => r.status)).toEqual(['scheduled', 'scheduled']);
    expect(rows.every((r) => !r.error)).toBe(true);
  });

  it('any other refusal is still marked failed (no unattended retries)', async () => {
    await db!.scheduledMessages.add(due({ id: 'm1' }) as any);
    sendMessage.mockRejectedValueOnce(new Error('Send failed: 422'));
    await runAutoSendTick(NOW);
    expect((await db!.scheduledMessages.get('m1'))!.status).toBe('failed');
  });
});

describe('offline actions', () => {
  it('stay queued while signed out, and replay after signing in', async () => {
    const action = makePendingAction({ type: 'archive', conversationId: 'c1', bridgeMessage: { type: 'ARCHIVE_CONVERSATION', conversationId: 'c1' } });
    await db!.pendingActions.add(action);

    setSignedOut(true);
    await drainActionQueue();
    expect(archiveConversation).not.toHaveBeenCalled();
    expect((await db!.pendingActions.get(action.id))!.status).toBe('queued');

    setSignedOut(false);
    await drainActionQueue();
    expect(archiveConversation).toHaveBeenCalledOnce();
    expect((await db!.pendingActions.get(action.id))!.status).toBe('confirmed');
  });

  it('a replay refused because the session ended stays queued, not failed and rolled back', async () => {
    const action = makePendingAction({ type: 'archive', conversationId: 'c1', bridgeMessage: { type: 'ARCHIVE_CONVERSATION', conversationId: 'c1' } });
    await db!.pendingActions.add(action);
    archiveConversation.mockImplementationOnce(async () => {
      setSignedOut(true);
      throw new NotSignedInError();
    });

    await drainActionQueue();

    expect((await db!.pendingActions.get(action.id))!.status).toBe('queued');
  });
});

describe('live connection', () => {
  it("doesn't start while signed out", async () => {
    setSignedOut(true);
    startRealtime();
    await new Promise((r) => setTimeout(r, 0));
    expect(realtimeFetch).not.toHaveBeenCalled();
  });

  it('a refused connect does not schedule a retry once signed out', async () => {
    vi.useFakeTimers();
    try {
      realtimeFetch.mockImplementationOnce(async () => {
        setSignedOut(true);
        throw new NotSignedInError();
      });
      startRealtime();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(realtimeFetch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sync', () => {
  /** Run one 30-second tick the way the alarm does. */
  async function tick() {
    const listeners = vi.mocked(chrome.alarms.onAlarm.addListener).mock.calls.map((c) => c[0]);
    listeners.at(-1)!({ name: 'inflow-sync' } as any);
    await new Promise((r) => setTimeout(r, 20));
  }

  it('skips its ticks while signed out, and polls again once signed in', async () => {
    setSignedOut(true);
    setupSyncCoordinator();
    await tick();
    expect(syncConversations).not.toHaveBeenCalled();

    setSignedOut(false);
    await tick();
    expect(syncConversations).toHaveBeenCalled();
  });
});
