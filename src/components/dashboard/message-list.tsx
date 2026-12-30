'use client';
import { Markdown } from '@cdk/markdown';


import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Check, MessageSquare, Pencil, Trash2, X } from 'lucide-react';
import { formatDate } from './format';
import { Message } from './types';
import { Attachment, MessageMedia } from './message-media';
import { ChatGPTMessageInfo } from './chatgpt-message';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { uiAuthHeaders } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import type { TranscriptTools } from './session-transcript';

interface MessageListProps extends Pick<TranscriptTools, 'spotlight' | 'action'> {
  sessionId: string;
  messages: Message[];
  onChanged: () => void;
  hasCompactions?: boolean;
  busyReview: boolean;
  statsEnabled: boolean;
  children?: React.ReactNode;
}

const modelOf = (m: Message) => m.base_model || m.BaseModel || 'unknown';
const observedOf = (m: Message) => m.observed_at || m.observedAt;

/**
 * A message is a "user" bubble (right-aligned), an agent/assistant/system/tool/
 * correction bubble (left-aligned), or a system-level block (full-width).
 */
function isUserRole(role: string) {
  return role === 'user';
}

/**
 * Chat-style message view. User messages float right, all others float left.
 * Compaction/system messages span the full width. Scrolls independently within
 * its parent container. Multi-select, inline edit, and bulk delete remain.
 */
export function MessageList({ sessionId, messages, onChanged, hasCompactions = false, busyReview, statsEnabled, spotlight, action, children }: MessageListProps) {
  const artifactsEnabled = useComponentEnabled('contextartifacts');
  const [media, setMedia] = useState<Record<string, Attachment[]>>({});
  const [mediaError, setMediaError] = useState('');
  // A stats refresh can return a fresh copy of the same transcript. Leave
  // playing media alone while the set of message anchors is unchanged.
  const anchors = useMemo(() => artifactsEnabled && messages.length
    ? JSON.stringify(messages.map(message => message.id)) : '', [artifactsEnabled, messages]);
  useEffect(() => {
    setMediaError('');
    if (!anchors) { setMedia({}); return; }
    const controller = new AbortController();
    fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}/attachments`, {
      headers: uiAuthHeaders(), signal: controller.signal, cache: 'no-store', redirect: 'error',
    })
      .then(async response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.disabled) { setMedia({}); return; }
        const grouped: Record<string, Attachment[]> = Object.create(null);
        for (const item of data.attachments) (grouped[item.messageId] ||= []).push(item);
        // Reuse unchanged lists so appending a message does not revoke the
        // object URL and interrupt playback in an earlier message.
        setMedia(previous => Object.fromEntries(Object.entries(grouped).map(([id, items]) =>
          [id, JSON.stringify(previous[id]) === JSON.stringify(items) ? previous[id] : items])));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMedia({});
          setMediaError('Session attachments are unavailable.');
        }
      });
    return () => controller.abort();
  }, [sessionId, anchors]);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  const [editingId, setEditingId] = useState('');
  const [editText, setEditText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const operation = useRef<HTMLDivElement>(null);

  const isNearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 80;

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) { el.scrollTop = el.scrollHeight; setAtBottom(true); }
  }, []);

  // Auto-scroll to latest messages on first load / when messages change and the user IS already at the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && !spotlight && !editingId && !selectMode && atBottom && messages.length > 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, atBottom, spotlight, editingId, selectMode]);

  // Another browser may remove a message during a selection.
  useEffect(() => {
    if (!selectMode) return;
    const ids = new Set(messages.map(message => message.id));
    setSelected(current => new Set([...current].filter(id => ids.has(id))));
  }, [selectMode, messages]);

  useEffect(() => {
    if (!spotlight) return;
    const frame = window.requestAnimationFrame(() => {
      const pane = scrollRef.current;
      const detail = operation.current;
      if (!pane || !detail) return;
      // Center short details, but keep the operation name visible when
      // the whole detail is taller than the available transcript pane.
      const offset = detail.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      pane.scrollTop += offset - Math.max(0, (pane.clientHeight - detail.offsetHeight) / 2);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [spotlight]);

  // Scroll to bottom when switching sessions (sessionId changes).
  useEffect(() => {
    scrollToBottom();
  }, [sessionId]);

  // Track whether the user has scrolled up.
  function handleScroll() {
    const el = scrollRef.current;
    if (el) setAtBottom(isNearBottom(el));
  }

  function authHeaders(): Record<string, string> {
    return { ...uiAuthHeaders() };
  }

  function exitSelect() {
    setSelectMode(false);
    setSelected(new Set());
    setLastSelected(null);
  }

  const allSelected = messages.length > 0 && selected.size === messages.length;

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(messages.map((m) => m.id)));
  }

  function onCheckboxClick(index: number, id: string, event: React.MouseEvent) {
    const lastIndex = event.shiftKey ? messages.findIndex(message => message.id === lastSelected) : -1;
    if (lastIndex >= 0) {
      const [a, b] = [Math.min(lastIndex, index), Math.max(lastIndex, index)];
      setSelected((prev) => {
        const next = new Set(prev);
        for (let i = a; i <= b; i += 1) next.add(messages[i].id);
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
    setLastSelected(id);
  }

  async function saveEdit(id: string) {
    const content = editText.trim();
    if (!content) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/messages/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ content }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        setError(data.error || 'Unable to edit message: session message correction / edit request - the server did not accept the change.');
        return;
      }
      setEditingId('');
      onChanged();
    } catch (err) {
      setError(diagnosticMessage({
        consequence: 'Unable to edit message',
        moduleProcess: 'session message correction / edit request',
        cause: `browser could not reach the edit endpoint; ${errorCause(err)}`,
      }));
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelected() {
    if (selected.size === 0) return;
    if (!window.confirm(`Delete ${selected.size} message(s)? This cannot be undone.`)) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/messages/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ message_ids: Array.from(selected) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        setError(data.error || 'Unable to delete messages: session message correction / delete request - the server did not accept the deletion.');
        return;
      }
      exitSelect();
      onChanged();
    } catch (err) {
      setError(diagnosticMessage({
        consequence: 'Unable to delete messages',
        moduleProcess: 'session message correction / delete request',
        cause: `browser could not reach the delete endpoint; ${errorCause(err)}`,
      }));
    } finally {
      setBusy(false);
    }
  }

  function bubbleTone(role: string, isUser: boolean) {
    if (isUser) return 'rounded-2xl rounded-br-md bg-sky-600 text-white shadow';
    if (role === 'assistant') return 'rounded-2xl rounded-bl-md border border-slate-200 bg-white text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
    return 'rounded-2xl rounded-bl-md border border-slate-200 bg-slate-100 text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100';
  }

  function bubblePadding(role: string) {
    return isUserRole(role) ? 'px-4 py-3' : 'px-4 py-3';
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header bar — pinned top */}
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <MessageSquare size={18} className="text-sky-600 dark:text-sky-300" />
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Messages</h3>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">{messages.length}</span>
        <div className="ml-auto flex items-center gap-2">
          {selectMode ? (
            <>
              <label className="flex cursor-pointer items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={allSelected} onChange={toggleAll} className="h-4 w-4 rounded border-slate-300 dark:border-slate-700" />
                Select all
              </label>
              <button
                className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/40"
                onClick={deleteSelected}
                disabled={busy || selected.size === 0}
                type="button"
              >
                <Trash2 size={14} /> Delete ({selected.size})
              </button>
              <button className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800" onClick={exitSelect} type="button">
                Done
              </button>
            </>
          ) : (
            messages.length > 0 && (
              <button
                className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={() => { setEditingId(''); setSelectMode(true); }}
                type="button"
              >
                Select / delete
              </button>
            )
          )}
        </div>
      </div>

      {error && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{error}</div>}
      {selectMode && <p className="mb-3 text-xs text-slate-400">Shift-click to select a range. Messages are folded to 5 lines while selecting.</p>}

      {/* Scrollable message list */}
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3" ref={scrollRef} onScroll={handleScroll}>
        {artifactsEnabled && mediaError && <p role="status" className="py-1 text-xs text-amber-800 dark:text-amber-300">{mediaError}</p>}
        {!atBottom && !spotlight && messages.length > 3 && (
          <button
            className="sticky bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 shadow-md hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            onClick={scrollToBottom}
            type="button"
          >
            <ArrowDown size={14} className="mr-1.5 inline-block" />
            Latest messages
          </button>
        )}
        {busyReview && messages.length === 0 ? <p role="status" className="p-3 text-sm">Loading messages…</p> : messages.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {hasCompactions ? 'No raw messages recorded. This session has compact summaries.' : 'No messages recorded yet.'}
          </div>
        ) : (
          <div className="space-y-4 py-1">
            {messages.map((message, index) => {
              const isEditing = editingId === message.id;
              const isUser = isUserRole(message.role);
              const focused = spotlight?.messageId === message.id;

              return (
                <div key={message.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                  {/* Left-side checkbox in select mode (only for non-user or any, shown on the left edge) */}
                  {selectMode && !isUser && (
                    <input
                      type="checkbox"
                      className="mr-2 mt-2 h-4 w-4 shrink-0 self-start rounded border-slate-300 dark:border-slate-700"
                      checked={selected.has(message.id)}
                      onChange={() => undefined}
                      onClick={(event) => onCheckboxClick(index, message.id, event)}
                    />
                  )}
                  {selectMode && isUser && (
                    <input
                      type="checkbox"
                      className="order-last ml-2 mt-2 h-4 w-4 shrink-0 self-start rounded border-slate-300 dark:border-slate-700"
                      checked={selected.has(message.id)}
                      onChange={() => undefined}
                      onClick={(event) => onCheckboxClick(index, message.id, event)}
                    />
                  )}

                  <article
                    aria-label={`Message #${message.ordinal}`} {...(focused ? spotlight?.attributes : {})}
                    className={`min-w-0 max-w-[92%] [overflow-wrap:anywhere] sm:max-w-[80%] ${bubbleTone(message.role, isUser)} ${bubblePadding(message.role)} ${focused ? 'ring-2 ring-sky-500 ring-offset-2 dark:ring-offset-slate-950' : selected.has(message.id) ? 'ring-2 ring-sky-400' : ''}`}
                  >
                    {/* Role badge + ordinal */}
                    <div className={`mb-1.5 flex flex-wrap items-center gap-2 text-xs ${isUser ? 'text-white' : 'text-slate-500 dark:text-slate-400'}`}>
                      <span className="font-semibold uppercase tracking-wide">{message.role}</span>
                      <span className="tabular-nums">#{message.ordinal}</span>
                      {!selectMode && !isEditing && action?.(message)}
                      {!selectMode && !isEditing && (
                        <button
                          className="rounded p-0.5 opacity-50 hover:opacity-100"
                          onClick={() => { setEditingId(message.id); setEditText(message.content); }}
                          type="button"
                          title="Edit message"
                          aria-label="Edit message"
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                    </div>

                    {/* Content or editor */}
                    {isEditing ? (
                      <div>
                        <textarea
                          className="h-40 w-full resize-y rounded-md border border-slate-300 bg-white p-2 text-sm text-slate-900 outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          value={editText}
                          onChange={(event) => setEditText(event.target.value)}
                        />
                        <div className="mt-2 flex gap-2">
                          <button className="inline-flex items-center gap-1 rounded-md bg-slate-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950" onClick={() => saveEdit(message.id)} disabled={busy || !editText.trim()} type="button">
                            <Check size={13} /> Save
                          </button>
                          <button className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => setEditingId('')} type="button">
                            <X size={13} /> Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>{message.role==='assistant' && !selectMode
                        ? <Markdown text={message.content} className="text-sm leading-6 text-slate-900 dark:text-slate-100" />
                        : <p className={`break-words text-sm leading-6 ${isUser ? 'text-white' : 'text-slate-900 dark:text-slate-100'} ${selectMode ? 'line-clamp-5' : 'whitespace-pre-wrap'}`}>{message.content}</p>}
                      {artifactsEnabled && media[message.id] && <MessageMedia items={media[message.id]} />}</>
                    )}

                    {!isEditing && (message.provider === 'chatgpt'
                      ? <ChatGPTMessageInfo message={message} stats={statsEnabled} />
                      : isUser ? <p className="mt-2 text-xs text-sky-50">{formatDate(observedOf(message))}</p>
                      : (
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                        {(message.provider || 'unknown')}/{modelOf(message)} &middot; {formatDate(observedOf(message))}
                      </p>
                    ))}
                    {focused && spotlight && <div ref={operation}>
                      {spotlight.detail}
                    </div>}
                  </article>
                </div>
              );
            })}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
