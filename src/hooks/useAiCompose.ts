import { useCallback, useEffect, useState } from 'react';
import { useAISession } from './useAISession';
import { useAiComposeStore, type AiComposeStatus } from '@/store/ai-compose-store';
import {
  buildComposePrompt,
  buildConnectNotePrompt,
  COMPOSE_SYSTEM_PROMPT,
  COMPOSE_MAX_TOKENS,
  CONNECT_NOTE_MAX_TOKENS,
  CONNECT_NOTE_SYSTEM_PROMPT,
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
  status: AiComposeStatus;
  error: string | null;
  setEnabled: (v: boolean) => void;
  setInstruction: (v: string) => void;
  /** Generate (or regenerate) a draft from the current instruction. */
  generate: () => Promise<void>;
  /** Approve the draft: send it now (one click). Never sends without this click. */
  approve: () => void;
  /** Discard the pending draft (stay in AI mode). */
  discard: () => void;
}

/**
 * AI Compose for the open thread. Owns generation (via the Quality-tier model)
 * and the approve/discard handoff. Approve dispatches `inflow:ai-compose-approve`
 * with { conversationId, text }; the ComposeBox listens and loads the text so the
 * user can edit and send it — the message is never sent automatically.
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

  const generate = useCallback(async () => {
    const store = useAiComposeStore.getState();
    const text = store.instruction.trim();
    if (!text || store.status === 'generating') return;
    store.setStatus('generating');
    store.setDraft('');

    let streamed = '';
    let failure: string | null = null;
    try {
      const prompt = connectNote
        ? buildConnectNotePrompt(connectNote.name, connectNote.headline, text)
        : buildComposePrompt(messages, participantNames, text);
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
        useAiComposeStore.getState().setDraft(null);
        // Say what actually went wrong. Rephrasing only helps when the model
        // genuinely came back empty, so that's the fallback, not the default.
        useAiComposeStore
          .getState()
          .setStatus('error', failure ? `${failure}.` : 'The AI returned nothing. Try rephrasing your instruction.');
        return;
      }
      useAiComposeStore.getState().setDraft(final);
      useAiComposeStore.getState().setStatus('idle');
    } catch (e: any) {
      useAiComposeStore.getState().setDraft(null);
      useAiComposeStore.getState().setStatus('error', e?.message || 'Could not generate a draft.');
    }
  }, [messages, participantNames, predict, connectNote?.name, connectNote?.headline]);

  const approve = useCallback(() => {
    const text = (useAiComposeStore.getState().draft || '').trim();
    if (!text) return;
    // One click: send it now, through the composer's normal send path (the user's
    // explicit approval IS the human-in-the-loop confirmation — nothing sends
    // without this click). Clear the pending draft; keep AI mode on for the next.
    document.dispatchEvent(
      new CustomEvent('inflow:ai-compose-send', { detail: { conversationId, text } }),
    );
    useAiComposeStore.setState({ draft: null, instruction: '', status: 'idle', error: null });
  }, [conversationId]);

  return {
    available,
    hideWhenUnavailable,
    enabled,
    instruction,
    draft,
    status,
    error,
    setEnabled,
    setInstruction,
    generate,
    approve,
    discard,
  };
}
