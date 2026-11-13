/**
 * Sending a connection request, pinned against a capture of LinkedIn's own
 * Connect button (2026-11-13). A wrong request here isn't a failed read: it
 * reaches LinkedIn as outreach, against a weekly allowance. IDs are made up.
 */
const mockVoyagerFetch = vi.fn();

vi.mock('../../entrypoints/background/api/client', () => ({
  voyagerFetch: mockVoyagerFetch,
}));
vi.mock('@/lib/debug-log', () => ({ debugLog: vi.fn() }));

const PERSON = 'urn:li:fsd_profile:ACoAAPERSON0001';

/** The normalized response LinkedIn sends back, trimmed to what matters. */
function accepted() {
  return {
    ok: true,
    json: async () => ({
      data: {
        value: {
          inviteeUrn: PERSON,
          invitationUrn: 'urn:li:fsd_invitation:7000000000000000001',
          '*invitation': 'urn:li:fsd_invitation:7000000000000000001',
          $type: 'com.linkedin.voyager.dash.relationships.invitation.InvitationCreationResult',
        },
        $type: 'com.linkedin.restli.common.ActionResponse',
      },
      included: [
        { entityUrn: 'urn:li:fsd_invitation:7000000000000000001', $type: 'com.linkedin.voyager.dash.relationships.invitation.Invitation' },
        {
          entityUrn: PERSON,
          $type: 'com.linkedin.voyager.dash.identity.profile.Profile',
          firstName: 'Dana',
          lastName: 'Whitfield',
          headline: 'Revenue cycle lead at Harbor Lane Billing',
          publicIdentifier: 'dana-whitfield-example',
          profilePicture: {
            displayImageReference: {
              vectorImage: {
                rootUrl: 'https://media.example.com/img/',
                artifacts: [{ width: 100, height: 100, fileIdentifyingUrlPathSegment: '100.jpg' }],
              },
            },
          },
        },
      ],
    }),
  };
}

beforeEach(() => {
  mockVoyagerFetch.mockReset().mockResolvedValue(accepted());
});

const call = () => mockVoyagerFetch.mock.calls[0];

it('posts to verifyQuotaAndCreateV2 with the decoration that returns the invitee', async () => {
  const { sendInvitation } = await import('../../entrypoints/background/api/relationships');
  await sendInvitation(PERSON, 'Hi Dana, good to meet you today.');
  const [path, init] = call();
  expect(path).toBe(
    '/voyagerRelationshipsDashMemberRelationships?action=verifyQuotaAndCreateV2' +
      '&decorationId=com.linkedin.voyager.dash.deco.relationships.InvitationCreationResultWithInvitee-3',
  );
  expect(init.method).toBe('POST');
  expect(init.headers['content-type']).toBe('application/json; charset=UTF-8');
  expect(mockVoyagerFetch).toHaveBeenCalledTimes(1);
});

it('sends the invitee and the note exactly as linkedin.com does', async () => {
  const { sendInvitation } = await import('../../entrypoints/background/api/relationships');
  await sendInvitation(PERSON, '  Hi Dana,\nGood to meet you today.  ');
  expect(JSON.parse(call()[1].body)).toEqual({
    invitee: { inviteeUnion: { memberProfile: PERSON } },
    customMessage: 'Hi Dana,\nGood to meet you today.',
  });
});

it('leaves customMessage out when there is no note', async () => {
  const { sendInvitation } = await import('../../entrypoints/background/api/relationships');
  await sendInvitation(PERSON, '   ');
  expect(JSON.parse(call()[1].body)).toEqual({ invitee: { inviteeUnion: { memberProfile: PERSON } } });
});

it('returns the new invitation id and the person LinkedIn sent back', async () => {
  const { sendInvitation } = await import('../../entrypoints/background/api/relationships');
  expect(await sendInvitation(PERSON)).toEqual({
    invitationId: '7000000000000000001',
    invitee: {
      name: 'Dana Whitfield',
      headline: 'Revenue cycle lead at Harbor Lane Billing',
      publicId: 'dana-whitfield-example',
      pictureUrl: 'https://media.example.com/img/100.jpg',
    },
  });
});

it("passes LinkedIn's own reason on a refusal, and says what usually causes a bare one", async () => {
  const { sendInvitation } = await import('../../entrypoints/background/api/relationships');
  mockVoyagerFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ data: { message: 'Invitation limit reached' } }) });
  await expect(sendInvitation(PERSON)).rejects.toThrow('LinkedIn refused the request: Invitation limit reached');
  mockVoyagerFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => { throw new Error('not json'); } });
  await expect(sendInvitation(PERSON)).rejects.toThrow(/\(400\).*weekly limit.*pending/);
  mockVoyagerFetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
  await expect(sendInvitation(PERSON)).rejects.toThrow(/limiting connection requests/);
});
