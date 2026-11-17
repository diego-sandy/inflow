import { SparkleIcon } from '@/components/common/SparkleIcon';
import type { AiComposeApi } from '@/hooks/useAiCompose';
import { CONNECT_NOTE_MAX } from '@/lib/connection-requests';
import { CONNECT_NOTE_TARGET } from '@/lib/ai-compose-prompt';

/**
 * The pending AI Compose draft, shown as a right-aligned bubble in the thread —
 * clearly marked "not sent". The user approves it (loads into the composer to
 * edit and send), regenerates, or discards it. Nothing here ever sends.
 */
export function AiDraftBubble({ ai, connectNote = false }: { ai: AiComposeApi; connectNote?: boolean }) {
  const generating = ai.status === 'generating';
  const isError = ai.status === 'error';
  const hasText = !!ai.draft && ai.draft.length > 0;
  // A connection note has to fit LinkedIn's limit before it can go.
  const noteLength = (ai.draft || '').trim().length;
  const tooLong = connectNote && noteLength > CONNECT_NOTE_MAX;

  return (
    <div className="flex flex-col items-end" data-ai-draft="">
      <div className="mb-1 flex items-center gap-1.5">
        <SparkleIcon className="h-3.5 w-3.5 text-blue-500 dark:text-blue-300" />
        <span className="text-[11px] font-medium text-blue-600 dark:text-blue-300">
          {generating ? 'AI is writing…' : isError ? 'AI draft failed' : connectNote ? 'AI note · not sent' : 'AI draft · not sent'}
        </span>
        {connectNote && hasText && !isError && (
          <span
            className={`text-[11px] tabular-nums ${noteLength > CONNECT_NOTE_MAX ? 'text-red-500' : noteLength > CONNECT_NOTE_TARGET ? 'text-amber-500' : 'text-fg-faint'}`}
            title={noteLength > CONNECT_NOTE_TARGET ? 'Over 200 only works on Premium' : undefined}
          >
            {noteLength}/{CONNECT_NOTE_MAX}
          </span>
        )}
      </div>

      <div className="max-w-[80%] rounded-2xl rounded-br-md border border-dashed border-blue-500/40 bg-blue-500/5 px-3.5 py-2.5 text-sm leading-relaxed text-fg">
        {isError ? (
          <span className="text-red-500 dark:text-red-400">{ai.error || 'Something went wrong.'}</span>
        ) : hasText ? (
          <span className="whitespace-pre-wrap">{ai.draft}</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-fg-muted">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500/60" />
            Thinking…
          </span>
        )}
      </div>

      {/* Actions appear once there's something to act on (idle+text, or error). */}
      {!generating && (hasText || isError) && (
        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={ai.generate}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-fg-secondary ring-1 ring-inset ring-edge transition-colors hover:text-fg-strong"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>
            {isError ? 'Try again' : 'Regenerate'}
          </button>
          <button
            type="button"
            onClick={ai.discard}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-fg-secondary ring-1 ring-inset ring-edge transition-colors hover:text-fg-strong"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            Discard
          </button>
          {hasText && (
            <button
              type="button"
              onClick={ai.approve}
              disabled={tooLong}
              title={tooLong ? `Too long for LinkedIn: regenerate, or keep it under ${CONNECT_NOTE_MAX}` : connectNote ? 'Send the connection request with this note now' : 'Send this message now'}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-500/15 px-2.5 py-1 text-xs font-semibold text-blue-700 ring-1 ring-inset ring-blue-500/30 transition-colors hover:bg-blue-500/25 disabled:cursor-not-allowed disabled:opacity-40 dark:text-blue-300"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
              {connectNote ? 'Approve & send request' : <>Approve &amp; send</>}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
