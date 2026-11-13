/**
 * Connection requests through inflow: the shared send path (the Connect form
 * and Claude's send_connection_request both use it) and Claude's switch and
 * caps. Bridge mocked, real (fake-indexeddb) database. Names are made up.
 */
import Dexie from 'dexie';

const sendBridgeMessage = vi.fn();
vi.mock('@/lib/bridge', () => ({
  sendBridgeMessage: (...args: any[]) => sendBridgeMessage(...args),
}));

import { switchDatabase, db } from '@/db/database';
import { callConnectorTool } from '@/lib/mcp/tools';
import { INVITE_LIMIT_PER_DAY, INVITE_LIMIT_PER_WEEK, setMcpPermission } from '@/lib/mcp/permissions';
import { sendConnectionRequest, CONNECT_NOTE_MAX } from '@/lib/connection-requests';
import { addSentInvitation, resetSentInvitationsCache, sentInvitationsSnapshot } from '@/hooks/useSentInvitations';
import { setLocalStore } from '../mocks/chrome';
import { useUIStore } from '@/store/ui-store';

const DANA = 'urn:li:fsd_profile:ACoAADANA';
const SAM = 'urn:li:fsd_profile:ACoAASAM';
const HOUR = 60 * 60 * 1000;

function accepted(id = '7000000000000000001') {
  return {
    success: true,
    data: { invitationId: id, invitee: { name: 'Dana Whitfield', headline: 'Billing lead', publicId: 'dana-w', pictureUrl: '' } },
  };
}

const sends = () => sendBridgeMessage.mock.calls.filter(([m]) => m.type === 'SEND_INVITATION');

beforeEach(async () => {
  sendBridgeMessage.mockReset().mockResolvedValue(accepted());
  await switchDatabase('MEMBER_CONNECT');
  await db!.connections.clear();
  resetSentInvitationsCache();
  setLocalStore('connectRequestLog', []);
  setLocalStore('mcpPermissions', {});
  useUIStore.setState({ mcpActivity: [], sentInvitationsCount: null });
});
afterEach(async () => {
  await Dexie.delete('InflowDB_MEMBER_CONNECT').catch(() => {});
});

describe('Claude', () => {
  it('is refused while "Send connection requests" is off, the default, and nothing is sent', async () => {
    await expect(callConnectorTool('send_connection_request', { profileUrn: DANA })).rejects.toThrow(
      /Send connection requests.*Settings › AI › Claude/,
    );
    expect(sends()).toHaveLength(0);
  });

  it('with it on, sends the request with the note and puts it on the Sent list', async () => {
    await setMcpPermission('connect', true);
    const out: any = await callConnectorTool('send_connection_request', { profileUrn: DANA, note: 'Hi Dana, good to meet you.' });

    expect(sends()).toEqual([[{ type: 'SEND_INVITATION', profileUrn: DANA, note: 'Hi Dana, good to meet you.' }]]);
    expect(out).toEqual({ sent: true, invitationId: '7000000000000000001', to: 'Dana Whitfield', withNote: true });
    expect(sentInvitationsSnapshot()[0]).toMatchObject({ toUrn: DANA, name: 'Dana Whitfield', message: 'Hi Dana, good to meet you.' });
    expect(useUIStore.getState().mcpActivity[0].text).toBe('Claude sent a connection request to Dana Whitfield');
  });

  it('stops at the daily cap and says when the next one can go', async () => {
    await setMcpPermission('connect', true);
    const now = Date.now();
    setLocalStore('connectRequestLog', Array.from({ length: INVITE_LIMIT_PER_DAY }, (_, i) => now - (i + 1) * HOUR));
    await expect(callConnectorTool('send_connection_request', { profileUrn: DANA })).rejects.toThrow(
      new RegExp(`${INVITE_LIMIT_PER_DAY} in the last day.*Nothing was sent`),
    );
    expect(sends()).toHaveLength(0);
  });

  it('stops at the weekly cap even when today is quiet', async () => {
    await setMcpPermission('connect', true);
    const now = Date.now();
    // Spread over the last six days, none in the last 24 hours.
    setLocalStore('connectRequestLog', Array.from({ length: INVITE_LIMIT_PER_WEEK }, (_, i) => now - 25 * HOUR - i * HOUR));
    await expect(callConnectorTool('send_connection_request', { profileUrn: DANA })).rejects.toThrow(
      new RegExp(`${INVITE_LIMIT_PER_WEEK} in the last week`),
    );
    expect(sends()).toHaveLength(0);
  });

  it("counts the user's own requests toward its caps", async () => {
    await setMcpPermission('connect', true);
    const now = Date.now();
    setLocalStore('connectRequestLog', Array.from({ length: INVITE_LIMIT_PER_DAY - 1 }, (_, i) => now - (i + 1) * 60_000));
    await sendConnectionRequest({ profileUrn: SAM }, '', { byClaude: false });
    await expect(callConnectorTool('send_connection_request', { profileUrn: DANA })).rejects.toThrow(/in the last day/);
  });
});

describe('the send path', () => {
  it("never holds the user's own requests to Claude's caps", async () => {
    const now = Date.now();
    setLocalStore('connectRequestLog', Array.from({ length: INVITE_LIMIT_PER_WEEK }, (_, i) => now - (i + 1) * 60_000));
    await sendConnectionRequest({ profileUrn: DANA }, '', { byClaude: false });
    expect(sends()).toHaveLength(1);
  });

  it('refuses someone already connected, or already asked, without sending', async () => {
    await db!.connections.put({ profileUrn: DANA, fullName: 'Dana Whitfield' } as any);
    await expect(sendConnectionRequest({ profileUrn: DANA }, '', { byClaude: false })).rejects.toThrow(/already connected/);
    addSentInvitation({ id: '1', toUrn: SAM, name: 'Sam Reyes', headline: '', pictureUrl: '', publicId: '', message: '', sentAt: 1 });
    await expect(sendConnectionRequest({ profileUrn: SAM }, '', { byClaude: false })).rejects.toThrow(/already pending/);
    expect(sends()).toHaveLength(0);
  });

  it('refuses a note over the limit and anything that is not a profile URN', async () => {
    await expect(sendConnectionRequest({ profileUrn: DANA }, 'x'.repeat(CONNECT_NOTE_MAX + 1), { byClaude: false })).rejects.toThrow(
      new RegExp(`at most ${CONNECT_NOTE_MAX}`),
    );
    await expect(sendConnectionRequest({ profileUrn: 'dana-whitfield' }, '', { byClaude: false })).rejects.toThrow(/profile URN/);
    expect(sends()).toHaveLength(0);
  });

  it('sends no note field for an empty note', async () => {
    await sendConnectionRequest({ profileUrn: DANA }, '   ', { byClaude: false });
    expect(sends()[0][0]).toEqual({ type: 'SEND_INVITATION', profileUrn: DANA });
  });

  it("passes LinkedIn's refusal on, and leaves the Sent list alone", async () => {
    sendBridgeMessage.mockResolvedValueOnce({ success: false, error: 'LinkedIn refused the request: Invitation limit reached' });
    await expect(sendConnectionRequest({ profileUrn: DANA }, '', { byClaude: false })).rejects.toThrow('Invitation limit reached');
    expect(sentInvitationsSnapshot()).toHaveLength(0);
  });

  it('falls back to what the caller knew when LinkedIn leaves the person out', async () => {
    sendBridgeMessage.mockResolvedValueOnce({ success: true, data: { invitationId: '9', invitee: { name: '', headline: '', publicId: '', pictureUrl: '' } } });
    const inv = await sendConnectionRequest({ profileUrn: SAM, name: 'Sam Reyes', headline: 'Ops at Harbor Lane' }, '', { byClaude: false });
    expect(inv).toMatchObject({ id: '9', name: 'Sam Reyes', headline: 'Ops at Harbor Lane' });
  });
});
