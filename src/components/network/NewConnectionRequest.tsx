import { useEffect, useRef, useState } from 'react';
import { GroupAvatar } from '../common/GroupAvatar';
import { sendBridgeMessage } from '@/lib/bridge';
import { db } from '@/db/database';
import { CONNECT_NOTE_MAX, sendConnectionRequest, type ConnectTarget } from '@/lib/connection-requests';
import { sentInvitationsSnapshot } from '@/hooks/useSentInvitations';
import type { SentInvitation } from '@/types/network';

interface Hit extends ConnectTarget {
  name: string;
  headline: string;
  pictureUrl: string;
  /** Why they can't be asked: already connected, or a request is pending. */
  status: 'connected' | 'pending' | null;
}

/** Look people up on LinkedIn, marking who is already connected or asked. */
async function search(query: string): Promise<Hit[]> {
  const res = await sendBridgeMessage({ type: 'TYPEAHEAD_SEARCH', query });
  if (!res?.success || !Array.isArray(res.data)) return [];
  const hits = (res.data as ConnectTarget[]).filter((h) => h.name && h.name !== 'LinkedIn Member');
  const connected = db ? await db.connections.bulkGet(hits.map((h) => h.profileUrn)) : [];
  const pending = new Set(sentInvitationsSnapshot().map((i) => i.toUrn));
  return hits.map((h, i) => ({
    profileUrn: h.profileUrn,
    name: h.name || '',
    headline: h.headline || '',
    pictureUrl: h.pictureUrl || '',
    publicId: h.publicId || '',
    status: connected[i] ? 'connected' : pending.has(h.profileUrn) ? 'pending' : null,
  }));
}

/**
 * The new connection request form, beside Connections › Sent: find someone,
 * add a note if you like, send. Sending is the same path Claude uses
 * (lib/connection-requests), and the request lands on the Sent list.
 */
export function NewConnectionRequest({ onSent, onCancel }: { onSent: (inv: SentInvitation) => void; onCancel: () => void }) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const [person, setPerson] = useState<Hit | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const latest = useRef('');

  useEffect(() => {
    if (!person) searchRef.current?.focus();
    else noteRef.current?.focus();
  }, [person]);

  useEffect(() => {
    const q = query.trim();
    latest.current = q;
    if (q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      search(q)
        .then((found) => {
          if (latest.current !== q) return;
          setHits(found);
          setActive(Math.max(0, found.findIndex((h) => !h.status)));
        })
        .catch(() => {})
        .finally(() => {
          if (latest.current === q) setSearching(false);
        });
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const pick = (hit: Hit | undefined) => {
    if (!hit || hit.status) return;
    setPerson(hit);
    setError(null);
  };

  const send = async () => {
    if (!person || sending) return;
    setSending(true);
    setError(null);
    try {
      onSent(await sendConnectionRequest(person, note, { byClaude: false }));
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setSending(false);
    }
  };

  const over = note.trim().length > CONNECT_NOTE_MAX;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="flex items-center border-b border-edge px-5 py-2.5">
        <h3 className="flex-1 truncate text-sm font-semibold text-fg-strong">New connection request</h3>
        <button onClick={onCancel} className="text-xs text-fg-muted hover:text-fg-strong">
          Cancel
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {!person ? (
          <>
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((i) => Math.min(i + 1, hits.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((i) => Math.max(i - 1, 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  pick(hits[active]);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancel();
                }
              }}
              placeholder="Search LinkedIn for a person…"
              aria-label="Search for a person"
              className="w-full rounded-lg bg-surface-input px-3 py-1.5 text-sm text-fg placeholder-fg-faint outline-none ring-1 ring-ring-muted focus:ring-blue-500/50"
            />
            {hits.length > 0 && (
              <ul role="listbox" aria-label="People" className="mt-2 overflow-hidden rounded-lg border border-edge bg-surface-raised py-1">
                {hits.map((h, i) => (
                  <li key={h.profileUrn} role="option" aria-selected={i === active} aria-disabled={!!h.status}>
                    <button
                      onClick={() => pick(h)}
                      onMouseEnter={() => setActive(i)}
                      disabled={!!h.status}
                      className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors disabled:cursor-default ${i === active && !h.status ? 'bg-surface-hover' : ''}`}
                    >
                      <GroupAvatar names={[h.name]} pictures={[h.pictureUrl]} size={32} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm font-medium ${h.status ? 'text-fg-muted' : 'text-fg-strong'}`}>{h.name}</span>
                        {h.headline && <span className="block truncate text-xs text-fg-muted">{h.headline}</span>}
                      </span>
                      {h.status && (
                        <span className="shrink-0 rounded-full bg-surface-input px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                          {h.status === 'connected' ? 'Connected' : 'Pending'}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {searching && hits.length === 0 && <p className="mt-3 text-center text-xs text-fg-faint">Searching…</p>}
            {!searching && query.trim().length >= 2 && hits.length === 0 && (
              <p className="mt-3 text-center text-xs text-fg-faint">No one found by that name.</p>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-lg bg-surface-raised px-3 py-2.5">
              <GroupAvatar names={[person.name]} pictures={[person.pictureUrl]} size={40} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-fg-strong">{person.name}</p>
                {person.headline && <p className="truncate text-xs text-fg-secondary">{person.headline}</p>}
              </div>
              <button onClick={() => setPerson(null)} disabled={sending} className="shrink-0 text-xs text-fg-muted hover:text-fg-strong">
                Change
              </button>
            </div>
            <label className="mt-4 block text-xs font-medium text-fg-secondary" htmlFor="connect-note">
              Note <span className="font-normal text-fg-muted">(optional)</span>
            </label>
            <textarea
              id="connect-note"
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancel();
                }
              }}
              rows={5}
              placeholder={`Hi ${person.name.split(' ')[0]}, …`}
              className="mt-1.5 w-full resize-none rounded-lg bg-surface-input px-3 py-2 text-sm leading-relaxed text-fg placeholder-fg-faint outline-none ring-1 ring-ring-muted focus:ring-blue-500/50"
            />
            <div className="mt-1 flex items-center justify-between text-[11px]">
              <span className="text-fg-faint">Free LinkedIn accounts get shorter notes and only a few a month.</span>
              <span className={`tabular-nums ${over ? 'font-medium text-red-500' : 'text-fg-muted'}`}>
                {note.trim().length}/{CONNECT_NOTE_MAX}
              </span>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-xs text-red-500 dark:text-red-400">
                {error}
              </p>
            )}
            <div className="mt-4 flex items-center justify-end gap-3">
              <span className="text-[11px] text-fg-faint">⌘↵ to send</span>
              <button
                onClick={() => void send()}
                disabled={sending || over}
                className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-50"
              >
                {sending ? 'Sending…' : 'Send request'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
