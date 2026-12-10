import { useCallback, useEffect, useState } from 'react';
import { useAISession } from './useAISession';
import { useAiComposeStore, type AiComposeStatus, type AiDraftVersion } from '@/store/ai-compose-store';
import {
  buildComposePrompt,
  buildConnectNotePrompt,
  COMPOSE_SYSTEM_PROMPT,
  COMPOSE_MAX_TOKENS,
  CONNECT_NOTE_MAX_TOKENS,
  CONNECT_NOTE_SYSTEM_PROMPT,
  type DraftRevision,
} from '@/lib/ai-compose-prompt';
import { getAIComposeHideWhenUnavailable } from '@/lib/ai-settings';
import type { Message } from '@/types/message';

export interface AiComposeApi {
  /** Whether any AI provider is usable (a key or the companion). */
  available: boolean;
  /** When true, hide the button entirely if unavailable (user preference). */
  hideWhenUnavailable: boolean;
  enabled: boolean;
  instruction: string;
  draft: string | null;
  /** Every result so far, and which one is on screen. */
  versions: AiDraftVersion[];
  versionIndex: number;
  /** The instructions behind the draft on screen, oldest first. */
  instructions: string[];
  status: AiComposeStatus;
  error: string | null;
  setEnabled: (v: boolean) => void;
  setInstruction: (v: string) => void;
  /** Run the typed instruction: a fresh draft, or, with one on screen, a revision of it. */
  generate: () => Promise<void>;
  /** Write the draft on screen again from the same instructions, as a new version. */
  regenerate: () => Promise<void>;
  /** Show another version; the next instruction revises that one. */
  showVersion: (index: number) => void;
  /** Approve the draft: send it now (one click). Never sends without this click. */
  approve: () => void;
  /** Put the draft in the reply box to change by hand, and leave AI mode. */
  edit: () => void;
  /** Discard the pending draft (stay in AI mode). */
  discard: () => void;
}

/**
 * AI Compose for the open thread. Owns generation (via the Quality-tier model)
 * and the handoffs: Approve dispatches `inflow:ai-compose-send` (the click is the
 * send confirmation), Edit dispatches `inflow:ai-compose-edit` so the ComposeBox
 * loads the text to change by hand. Nothing is ever sent automatically.
 *
 * With a draft on screen, the next instruction revises that draft (the model
 * gets the draft and the instructions behind it) rather than starting over.
 */
export function useAiCompose({
  conversationId,
  messages,
  participantNames,
  connectNote = null,
}: {
  conversationId: string;
  messages: Message[];
  participantNames: string[];
  /** Set while the New connection switch is on: write a request note for this person instead. */
  connectNote?: { name: string; headline: string } | null;
}): AiComposeApi {
  const { available, predict } = useAISession();
  const [hideWhenUnavailable, setHideWhenUnavailable] = useState(false);
  const enabled = useAiComposeStore((s) => s.enabled);
  const instruction = useAiComposeStore((s) => s.instruction);
  const draft = useAiComposeStore((s) => s.draft);
  const versions = useAiComposeStore((s) => s.versions);
  const versionIndex = useAiComposeStore((s) => s.versionIndex);
  const showVersion = useAiComposeStore((s) => s.showVersion);
  const status = useAiComposeStore((s) => s.status);
  const error = useAiComposeStore((s) => s.error);
  const setEnabled = useAiComposeStore((s) => s.setEnabled);
  const setInstruction = useAiComposeStore((s) => s.setInstruction);
  const discard = useAiComposeStore((s) => s.discard);

  // Point the store at this thread; clears any pending draft from a prior one.
  useEffect(() => {
    useAiComposeStore.getState().focusConversation(conversationId);
  }, [conversationId]);

  // Load + watch the "hide when unavailable" preference.
  useEffect(() => {
    let cancelled = false;
    getAIComposeHideWhenUnavailable().then((v) => { if (!cancelled) setHideWhenUnavailable(v); }).catch(() => {});
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if ('aiComposeHideWhenUnavailable' in changes) {
        setHideWhenUnavailable(changes.aiComposeHideWhenUnavailable.newValue === true);
      }
    };
    chrome?.storage?.local?.onChanged?.addListener?.(listener);
    return () => { cancelled = true; chrome?.storage?.local?.onChanged?.removeListener?.(listener); };
  }, []);

  /**
   * Write one version. `instruction` is the newest instruction; `base` is the
   * version it revises (null = write fresh); `earlier` the instructions before.
   */
  const run = useCallback(
    async (instruction: string, base: number | null, earlier: string[]) => {
      const store = useAiComposeStore.getState();
      if (store.status === 'generating') return;
      const baseText = base !== null ? store.versions[base]?.text ?? null : null;
      const revision: DraftRevision | null = baseText ? { draft: baseText, earlier } : null;
      store.setStatus('generating');
      store.setDraft('');

      // On failure, put back what was on screen rather than losing it, and the
      // instruction too, so Try again (or Enter) can run it again.
      const restore = () => {
        const s2 = useAiComposeStore.getState();
        s2.setDraft(s2.versions[s2.versionIndex]?.text ?? null);
        if (!s2.instruction.trim()) s2.setInstruction(instruction);
      };
      let streamed = '';
      let failure: string | null = null;
      try {
        const prompt = connectNote
          ? buildConnectNotePrompt(connectNote.name, connectNote.headline, instruction, revision)
          : buildComposePrompt(messages, participantNames, instruction, revision);
        const result = await predict(prompt, {
          tier: 'quality',
          systemPrompt: connectNote ? CONNECT_NOTE_SYSTEM_PROMPT : COMPOSE_SYSTEM_PROMPT,
          maxTokens: connectNote ? CONNECT_NOTE_MAX_TOKENS : COMPOSE_MAX_TOKENS,
          fullResponse: true,
          temperature: 0.7,
          onToken: (chunk) => {
            streamed += chunk;
            useAiComposeStore.getState().setDraft(streamed);
          },
          onFailure: (reason) => {
            failure = reason;
          },
        });
        const final = (result || streamed).trim();
        if (!final) {
          restore();
          // Say what actually went wrong. Rephrasing only helps when the model
          // genuinely came back empty, so that's the fallback, not the default.
          useAiComposeStore
            .getState()
            .setStatus('error', failure ? `${failure}.` : 'The AI returned nothing. Try rephrasing your instruction.');
          return;
        }
        useAiComposeStore.getState().addVersion({ text: final, instructions: [...earlier, instruction], from: revision ? base : null });
        useAiComposeStore.getState().setStatus('idle');
      } catch (e: any) {
        restore();
        useAiComposeStore.getState().setStatus('error', e?.message || 'Could not generate a draft.');
      }
    },
    [messages, participantNames, predict, connectNote?.name, connectNote?.headline],
  );

  const generate = useCallback(async () => {
    const store = useAiComposeStore.getState();
    const text = store.instruction.trim();
    if (!text || store.status === 'generating') return;
    // The box clears so it's ready for the next change ("Tell the AI what to change…").
    store.setInstruction('');
    const current = store.versions[store.versionIndex];
    if (current) await run(text, store.versionIndex, current.instructions);
    else await run(text, null, []);
  }, [run]);

  const regenerate = useCallback(async () => {
    const store = useAiComposeStore.getState();
    const current = store.versions[store.versionIndex];
    if (!current || current.instructions.length === 0) return;
    const last = current.instructions[current.instructions.length - 1];
    await run(last, current.from, current.instructions.slice(0, -1));
  }, [run]);

  const edit = useCallback(() => {
    const text = (useAiComposeStore.getState().draft || '').trim();
    if (!text) return;
    document.dispatchEvent(new CustomEvent('inflow:ai-compose-edit', { detail: { conversationId, text } }));
    useAiComposeStore.getState().discard();
    useAiComposeStore.getState().setInstruction('');
    useAiComposeStore.getState().setEnabled(false);
  }, [conversationId]);

  const approve = useCallback(() => {
    const text = (useAiComposeStore.getState().draft || '').trim();
    if (!text) return;
    // One click: send it now, through the composer's normal send path (the user's
    // explicit approval IS the human-in-the-loop confirmation — nothing sends
    // without this click). Clear the pending draft; keep AI mode on for the next.
    document.dispatchEvent(
      new CustomEvent('inflow:ai-compose-send', { detail: { conversationId, text } }),
    );
    useAiComposeStore.getState().discard();
    useAiComposeStore.getState().setInstruction('');
  }, [conversationId]);

  return {
    available,
    hideWhenUnavailable,
    enabled,
    instruction,
    draft,
    versions,
    versionIndex,
    instructions: versions[versionIndex]?.instructions ?? [],
    status,
    error,
    setEnabled,
    setInstruction,
    generate,
    regenerate,
    showVersion,
    approve,
    edit,
    discard,
  };
}
