'use client';

import { memo, useCallback, useMemo, useState } from 'react';
import { buildTimeline, type StatEvent } from '@/lib/stats/timeline.mjs';
import type { DecisionWait } from '@/lib/stats/activity.mjs';
import type { Message } from './types';
import { CompactionList } from './compaction-list';
import { MessageList } from './message-list';
import { SessionStats } from './session-stats';
import { describeRows } from './stats-display';

type Props = {
  sessionId: string;
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: Message[];
  events: StatEvent[] | null;
  decisionWaits: DecisionWait[];
  progress: number;
  busy: boolean;
  error: string;
  notice: string;
  refresh: () => void;
  refreshKey: number;
  onChanged: () => void;
};

type Target = { messageId: string } | { key: string };

// Keep selection local to this session. Auto-refreshes can only restore an
// exact match. Never attach a removed operation to its former row number.
export const SessionTranscript = memo(function SessionTranscript({
  sessionId, enabled, open, onOpenChange, messages, events, decisionWaits, progress, busy, error, notice, refresh, refreshKey, onChanged,
}: Props) {
  const [compactions, setCompactions] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const view = useMemo(() => {
    if (!open || !events) return null;
    try {
      const timeline = buildTimeline(messages, events);
      return { timeline, entries: describeRows(timeline.rows) };
    } catch {
      return null;
    }
  }, [events, messages, open]);
  const spotlight = useMemo(() => {
    if (!target || !view) return null;
    const entry = 'messageId' in target
      ? view.entries.find(({ row }) => row.kind === 'message' && row.messageId === target.messageId)
      : view.entries.find(({ row }) => row.key === target.key);
    return entry ? { entry, fromMessage: 'messageId' in target } : null;
  }, [target, view]);
  const locate = useCallback((messageId: string) => {
    setTarget({ messageId });
    onOpenChange(true);
  }, [onOpenChange]);

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="min-h-0 flex-1 overflow-hidden px-3 pt-2 sm:px-5 sm:pt-3">
      {error ? <div role="alert" className="text-sm text-amber-800 dark:text-amber-300">
        {error} <button type="button" className="underline" onClick={refresh}>Refresh messages</button>
      </div> : <MessageList sessionId={sessionId} messages={messages} onChanged={onChanged}
        hasCompactions={compactions > 0} busyReview={busy} spotlight={spotlight} locate={enabled ? locate : undefined}>
        <CompactionList key={refreshKey} sessionId={sessionId} onLoaded={setCompactions} />
      </MessageList>}
    </div>
    {enabled && <SessionStats sessionId={sessionId} open={open} onOpenChange={value => { setTarget(null); onOpenChange(value); }}
      busy={busy} timeline={view?.timeline} entries={view?.entries} spotlight={spotlight}
      decisionWaits={decisionWaits} progress={progress}
      notice={notice || (events?.length === 0 && messages.length ? 'Unmeasured activity. Only message timestamps and any available decision intervals are shown.' : '')}
      error={error || (events && !view ? 'Session stats could not display these measurements.' : '')}
      refresh={refresh} choose={key => setTarget(key ? { key } : null)} />}
  </div>;
});
