import { create } from 'zustand';

/**
 * State for AI Compose in the thread: the user flips the mode on, types an
 * instruction, and the model writes a pending draft shown as a bubble in the
 * thread that the user approves (sends), edits by hand, or discards.
 *
 * Once there's a draft, the next instruction revises it ("shorter", "don't
 * mention the call") instead of starting over. Every result is kept as a
 * version, with the instructions that led to it, so a change that made it
 * worse can be stepped back from.
 *
 * One active conversation at a time (the open thread). `enabled` is sticky across
 * thread switches within the session; the per-thread instruction/draft reset when
 * the conversation changes so a draft never leaks into the wrong thread.
 */
export type AiComposeStatus = 'idle' | 'generating' | 'error';

export interface AiDraftVersion {
  text: string;
  /** The instructions that produced it, oldest first. */
  instructions: string[];
  /** The version it revised (index into versions), or null if written fresh. */
  from: number | null;
}

interface AiComposeState {
  conversationId: string | null;
  enabled: boolean;
  instruction: string;
  /** The draft on screen: the selected version, or the text streaming in. null = nothing pending. */
  draft: string | null;
  versions: AiDraftVersion[];
  /** Which version is shown (and gets revised next). -1 = none. */
  versionIndex: number;
  status: AiComposeStatus;
  error: string | null;

  /** Point the store at a conversation, clearing per-thread ephemeral state. */
  focusConversation: (id: string) => void;
  setEnabled: (v: boolean) => void;
  setInstruction: (v: string) => void;
  setDraft: (v: string | null) => void;
  setStatus: (status: AiComposeStatus, error?: string | null) => void;
  /** Keep a finished result as a new version and show it. */
  addVersion: (v: AiDraftVersion) => void;
  /** Show another version (clamped); that's the one the next instruction revises. */
  showVersion: (index: number) => void;
  /** Clear the pending draft and its versions (Discard), keeping the mode on to rewrite. */
  discard: () => void;
}

const CLEARED = { draft: null, versions: [] as AiDraftVersion[], versionIndex: -1, status: 'idle' as const, error: null };

export const useAiComposeStore = create<AiComposeState>((set) => ({
  conversationId: null,
  enabled: false,
  instruction: '',
  ...CLEARED,

  focusConversation: (id) =>
    set((s) => (s.conversationId === id ? {} : { conversationId: id, instruction: '', ...CLEARED })),
  setEnabled: (v) => set({ enabled: v }),
  setInstruction: (v) => set({ instruction: v }),
  setDraft: (v) => set({ draft: v }),
  setStatus: (status, error = null) => set({ status, error: status === 'error' ? error : null }),
  addVersion: (v) =>
    set((s) => ({ versions: [...s.versions, v], versionIndex: s.versions.length, draft: v.text })),
  showVersion: (index) =>
    set((s) => {
      if (s.versions.length === 0 || s.status === 'generating') return {};
      const i = Math.max(0, Math.min(index, s.versions.length - 1));
      return { versionIndex: i, draft: s.versions[i].text, status: 'idle', error: null };
    }),
  discard: () => set({ ...CLEARED }),
}));
