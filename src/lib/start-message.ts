import { db } from '@/db/database';
import { useUIStore } from '@/store/ui-store';
import { makeDraftConversationId } from '@/lib/draft-conversation';
import { navigateToConversation } from '@/lib/navigate-to-conversation';
import type { Conversation } from '@/types/conversation';

export interface MessageTarget {
  profileUrn: string;
  name: string;
  pictureUrl?: string;
  headline?: string;
}

/**
 * "Message" on a person: open your 1:1 chat with them, wherever it lives
 * (Primary, Other, Archive…), or, if you've never talked, a new message
 * already addressed to them with the cursor in the box.
 *
 * Group threads they're in don't count: Message means talking to them alone.
 * The new message is the same placeholder draft the New Message composer
 * makes (same id), so an unsent draft to them is reopened, not duplicated.
 */
export async function startMessageWith(person: MessageTarget): Promise<void> {
  const store = useUIStore.getState();
  const oneToOne = (await db.conversations
    .filter((c) => c.participantUrns?.length === 1 && c.participantUrns[0] === person.profileUrn)
    .toArray())
    .filter((c) => c.draft !== 1)
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0];

  if (oneToOne) {
    await navigateToConversation(oneToOne.id);
    store.requestComposeFocus(oneToOne.id);
    return;
  }

  const id = makeDraftConversationId([person.profileUrn]);
  if (!(await db.conversations.get(id))) {
    const draft: Conversation = {
      id,
      participantUrns: [person.profileUrn],
      participantNames: [person.name],
      participantPictures: [person.pictureUrl || ''],
      participantHeadlines: [person.headline || ''],
      lastMessage: '',
      lastActivityAt: Date.now(),
      read: 1,
      archived: 0,
      category: 'PRIMARY_INBOX',
      draft: 1,
    };
    await db.conversations.put(draft);
  }
  // Drafts are listed under Primary.
  store.setActiveSection('inbox');
  store.setInboxTab('focused');
  useUIStore.setState({ _pendingRestore: null, searchQuery: '' });
  store.openThread(id, 0);
  store.requestComposeFocus(id);
}
