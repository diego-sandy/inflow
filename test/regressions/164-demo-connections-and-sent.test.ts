/**
 * Demo mode, for the connection-request flow:
 * - the people in the inbox are connections (they shared no URN with the
 *   Connections list before, so everyone looked "Not connected");
 * - a few made-up people aren't connections, to InMail or ask to connect;
 * - Connections › Sent answers (it showed "Failed to load sent invitations"),
 *   with one request already pending, and requests sent in the demo join it.
 */
import { switchDatabase, db } from '@/db/database';
import { seedDemoData, handleDemoBridgeMessage, DEMO_STRANGERS } from '@/lib/demo-mode';

beforeEach(async () => {
  await switchDatabase('demo-164-' + Math.random().toString(36).slice(2));
  await seedDemoData();
});

it('everyone you have a conversation with is a connection', async () => {
  const conversations = await db!.conversations.toArray();
  const connected = new Set(await db!.connections.toCollection().primaryKeys());
  expect(conversations.length).toBeGreaterThan(0);
  for (const c of conversations) for (const urn of c.participantUrns) expect(connected.has(urn)).toBe(true);
});

it('seeds a few people who are not connections, with headlines', async () => {
  for (const s of DEMO_STRANGERS) {
    expect(await db!.connections.get(s.urn)).toBeUndefined();
    const p = await db!.profiles.get(s.urn);
    expect(p?.occupation).toBeTruthy();
  }
});

it('re-seeds an older demo database whose inbox people were not connections', async () => {
  const first = await db!.conversations.toCollection().first();
  // The first row by key is the one the seeder checks.
  await db!.conversations.update(first!.id, { participantUrns: ['urn:li:fsd_profile:demo-0'] });
  await seedDemoData();
  const again = await db!.conversations.get(first!.id);
  expect(again?.participantUrns[0]).toMatch(/^urn:li:fsd_profile:demo-conn-/);
});

it('Sent lists a pending request, and a request sent in the demo joins it', async () => {
  const before = await handleDemoBridgeMessage({ type: 'FETCH_SENT_INVITATIONS' });
  expect(before.success).toBe(true);
  const pending = before.data.invitations as any[];
  expect(pending.some((i) => i.toUrn === DEMO_STRANGERS[2].urn)).toBe(true);

  const dana = DEMO_STRANGERS[0];
  const sent = await handleDemoBridgeMessage({ type: 'SEND_INVITATION', profileUrn: dana.urn, note: 'Hi Dana' });
  expect(sent.data.invitee.name).toBe('Dana Whitfield');

  const after = (await handleDemoBridgeMessage({ type: 'FETCH_SENT_INVITATIONS' })).data.invitations as any[];
  expect(after[0]).toMatchObject({ toUrn: dana.urn, name: 'Dana Whitfield', message: 'Hi Dana' });
  expect(after.length).toBe(pending.length + 1);
});
